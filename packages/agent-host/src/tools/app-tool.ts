import { z } from 'zod'
import { errorMessage, oneLineText } from '@cc/protocol'
import type { AppToolResult, AppToolSpec } from '../adapters/contract/session-apps.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { appGuide } from './app-guide.js'
import { counted, plainQuoted } from '../kernel/tool-answers.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { action, findWords, type ActionSpec, type ToolSpec } from './action-tool.js'
import { toolDone, quote, toolRefusal, wordsRefused } from './answer.js'
import { call } from '../kernel/call-shape.js'
import type { NotAttachable } from '../miniapps/port.js'
import type { ToolContext } from './context.js'
import { scheduleCall, type CallArgs } from './app-schedule.js'
import { WHEN_ARGS } from './schedule-texts.js'
import type { AppChecked } from '../sessions/port.js'
import { find, givenWords, wordsTooLong } from '../kernel/find.js'

const appCall = (action: string, args: Parameters<typeof call>[2] = {}) => call('miniapp', action, args)

const authorLine = (text: string | undefined): string => oneLineText((text ?? '').split('\n')[0]?.trim() ?? '', 200)

function argsOf(t: AppToolSpec): string {
  const props = t.inputSchema.properties
  const required = new Set(Array.isArray(t.inputSchema.required) ? t.inputSchema.required.filter((r): r is string => typeof r === 'string') : [])
  const names = props && typeof props === 'object' && !Array.isArray(props) ? Object.keys(props).map((k) => (required.has(k) ? k : `${k}?`)) : []
  return names.length ? ` {${names.join(', ')}}` : ''
}

export function appToolsText(app: string, tools: readonly AppToolSpec[]): string {
  if (!tools.length) return `${app} lists no tools yet.`
  return tools.map((t) => `- ${t.name}${argsOf(t)}: ${authorLine(t.description)}`).join('\n')
}

function toolOutputOf(r: AppToolResult): ToolOutput {
  const text = r.content
    .map((c) => (typeof c === 'object' && c !== null && 'type' in c && c.type === 'text' && 'text' in c && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n')
  return { text, content: r.content, isError: r.isError === true, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
}

async function findApps(args: { words?: string | string[]; miniapp?: string }, ctx: ToolContext): Promise<ToolOutput> {
  if (wordsTooLong(args.words)) return wordsRefused('listed')
  const words = givenWords(args.words)
  const live = ctx.apps.live(ctx.sessionId)
  await live?.ready?.()
  const own = live?.current() ?? []
  if (args.miniapp) {
    const reached = ctx.appsModule.namedMiniapp(own, args.miniapp) ?? (await attached(args.miniapp, ctx))
    const entry = reached && !('error' in reached) ? reached : undefined
    if (!entry || !live) return unusable('found', args.miniapp, reached, ctx)
    const tools = await live.tools(entry.server).catch(errorMessage)
    if (typeof tools === 'string') return toolRefusal('found', tools)
    const help = tools.find((t) => t.name === 'help')
    const here = ctx.appsModule.namedMiniapp(own, args.miniapp) ? ' (this project)' : ''
    return toolDone(`${entry.name}${here}, ${tools.length} tools.${help ? ' It has a help tool: call it first for which tool does what.' : ''}\n${appToolsText(entry.name, tools)}`, {
      next: `${appCall('call', { miniapp: entry.name, tool: help ? 'help' : '…' })}.`,
    })
  }
  const more = await ctx.apps.find(ctx.sessionId, words)
  const others = more.ok ? more.apps.filter((a) => !own.some((o) => o.name === a.ref)) : []
  const rows = [
    ...own.map((a) => ({ name: a.name, what: [a.title, a.description].filter(Boolean).join(': '), where: 'yours' })),
    ...others.map((a) => ({ name: a.ref, what: [a.name, a.description].filter(Boolean).join(': '), where: a.project === null ? "the person's own" : `project ${a.project}${a.machine ? ` on ${a.machine}` : ''}` })),
  ]
  const listed = find(words, rows, (r) => [r.name, r.what, r.where])
  const away = more.ok ? (more.away ?? []).map((m) => `${trustedJsonText(m.name)} ${ctx.appsModule.miniappsNotAsked(m.why)}.`) : [more.error]
  const [first] = listed
  if (!first) return toolDone(['No Centralu mini app matches.', ...away].join('\n'), { next: `${appCall('guide')} says how to build one.` })
  return toolDone([...listed.map((r) => `- ${r.name} (${r.where}): ${trustedJsonText(r.what)}`), ...away].join('\n'), { next: `${appCall('find', { miniapp: first.name })} lists its tools.` })
}

function notAttachableText(n: NotAttachable, ctx: ToolContext): string {
  switch (n.why) {
    case 'off':
      return ctx.appsModule.offRefusal(n.ref)
    case 'own':
      return `${n.ref} is this project's own Centralu mini app; it is attached already when the project is trusted.`
    case 'untrusted':
      return `${n.ref} is in a project the person has not trusted, so it does not run.`
    case 'cannotRun':
      return `${n.ref} cannot run now (${n.status}${n.error !== null ? `: ${plainQuoted(n.error, 300)}` : ''}).`
    case 'insideProject':
      return ctx.appsModule.insideProjectRefusal(n.ref)
    case 'other':
      return `${n.ref} cannot be attached to this session.`
  }
}

async function attached(app: string, ctx: ToolContext) {
  const r = await ctx.apps.reach(ctx.sessionId, app)
  if (!r.ok) return 'unknown' in r ? undefined : { error: 'notAttachable' in r ? notAttachableText(r.notAttachable, ctx) : r.error }
  const now = ctx.apps.live(ctx.sessionId)?.current() ?? []
  return ctx.appsModule.namedMiniapp(now, app) ?? now.find((a) => a.server === r.server)
}

async function unusable(verb: string, app: string, reached: { error: string } | object | undefined, ctx: ToolContext): Promise<ToolOutput> {
  if (reached && 'error' in reached && typeof reached.error === 'string') return toolRefusal(verb, reached.error)
  const more = await ctx.apps.find(ctx.sessionId)
  const names = [...(ctx.apps.live(ctx.sessionId)?.current() ?? []).map((a) => a.name), ...(more.ok ? more.apps.map((a) => a.ref) : [])]
  const like = find(app, names, (n) => [n])
  return toolRefusal(verb, `no Centralu mini app is named ${trustedJsonText(app)}.${like.length ? ` Centralu mini apps with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`, `${appCall('find')} lists them.`)
}

const stillRunningText = (waitMs: number, app: string, runId: string, runStatusTool: string) =>
  `This call is still running (past ${Math.round(waitMs / 1000)} s). Run id: ${runId}\n` +
  `The call has not stopped and carries on. Do not call it again: ${appCall('call', { miniapp: app, tool: runStatusTool, input: { run_id: runId } })} gives its result.`

async function callApp(args: CallArgs, ctx: ToolContext): Promise<ToolOutput> {
  const live = ctx.apps.live(ctx.sessionId)
  await live?.ready?.()
  const reached = ctx.appsModule.namedMiniapp(live?.current() ?? [], args.miniapp) ?? (await attached(args.miniapp, ctx))
  const entry = reached && !('error' in reached) ? reached : undefined
  if (!entry || !live) return unusable('called', args.miniapp, reached, ctx)
  if (args.at !== undefined || args.every !== undefined) return scheduleCall(ctx, live, entry, args)
  const out = toolOutputOf(await live.call(entry.server, args.tool, args.input ?? {}, { ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.callId ? { callId: ctx.callId } : {}), ...(ctx.waitMs ? { waitMs: ctx.waitMs } : {}) }))
  const runId = out.structuredContent?.status === 'running' ? out.structuredContent.runId : undefined
  const still = typeof runId === 'string' && ctx.waitMs ? stillRunningText(ctx.waitMs, entry.name, runId, ctx.appsModule.RUN_STATUS_TOOL) : null
  const r = still === null ? out : { ...out, text: still, content: [{ type: 'text', text: still }] }
  const from = quote(r.text, entry.name)
  return { ...r, text: from, ...(r.content ? { content: [{ type: 'text', text: from.split('\n')[0] }, ...r.content] } : {}) }
}

function checkedText(c: AppChecked): string {
  const name = trustedJsonText(c.app)
  const head = c.restarted ? `Restarted ${name} from the current files.` : `Did not restart ${name}${c.notes.length ? `: ${c.notes.join('; ')}` : ''}.`
  const line = (f: AppChecked['findings'][number]) => `- ${f.where}: ${f.message}`
  const problems = c.findings.filter((f) => f.level === 'problem')
  const warnings = c.findings.filter((f) => f.level === 'warning')
  return [
    problems.length ? `${head} ${counted(problems.length, 'problem')}:` : `${head} No problems.`,
    ...problems.map(line),
    ...(warnings.length ? [`${counted(warnings.length, 'warning')}:`, ...warnings.map(line)] : []),
    problems.length
      ? `Next: fix them (${appCall('guide')} has the rules a Centralu mini app follows) and call ${appCall('check')} again; when it reports none, tell the person in one line what changed.`
      : 'Next: tell the person in one line what changed.',
  ].join('\n')
}

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'find',
    summary: 'the Centralu mini apps you can use.',
    args: z.object({ words: findWords().optional(), miniapp: z.string().optional().describe("one Centralu mini app's name, as find lists it: its tools and their arguments") }),
    run: (a, ctx) => findApps(a, ctx),
  }),
  action({
    name: 'call',
    summary: "run one of a mini app's tools.",
    detail: 'With at or every it runs then, as your call, until you end it or this session is archived. Its answer goes to nobody; you are told when it fails.',
    args: z.object({ miniapp: z.string().describe("the Centralu mini app's name, as find lists it"), tool: z.string().describe("the tool's name, as find {miniapp} lists it"), input: z.record(z.string(), z.unknown()).optional().describe("the tool's arguments"), ...WHEN_ARGS }),
    example: { miniapp: 'project-board', tool: 'help', input: {} },
    run: (a, ctx) => callApp(a, ctx),
  }),
  action({
    name: 'guide',
    summary: 'how to build or change a mini app.',
    args: z.object({}),
    run: (_a, ctx) => ({ text: appGuide(ctx.guide(), ctx.appsModule.miniappPlaces()) }),
  }),
  action({
    name: 'check',
    summary: 'restart a mini app and report its problems.',
    args: z.object({ miniapp: z.string().optional().describe('the Centralu mini app; the one in this folder if left out') }),
    run: async (a, ctx) => {
      const r = await ctx.apps.check(ctx.sessionId, a.miniapp)
      if (r.ok) return { text: checkedText(r.checked) }
      return toolRefusal('restarted', r.text, r.notEditable ? 'ask a session in its project.' : undefined)
    },
  }),
]

export const APP_TOOL: ToolSpec<ToolContext> = {
  name: 'miniapp',
  title: 'use and build Centralu mini apps',
  purpose:
    'Use this for Centralu mini apps: programs that run inside Centralu, with tools agents call and screens the person uses. ' +
    'Before doing by hand what a mini app may do (pull requests, CI, merges, releases), look for one with find.',
  actions: ACTIONS,
}
