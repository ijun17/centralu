import { z } from 'zod'
import type { ToolOutput } from '../apps/contract.js'
import { appGuide } from './app-guide.js'
import { namedApp } from '../sessions/session-apps.js'
import { RUN_STATUS_TOOL } from '../sessions/app-call-bounds.js'
import { appToolsText, counted, toolOutputOf } from '../tool-answers.js'
import { trustedJsonText } from '../json-value.js'
import { action, findWords, type ActionSpec, type ToolSpec } from './action-tool.js'
import { toolDone, quote, toolRefusal, wordsRefused } from './answer.js'
import { call, FILL } from '../call-shape.js'
import { appPlaces, offRefusal } from '../apps/external/runtime.js'
import type { NotAttachable } from '../sessions/app-access.js'
import type { ToolContext } from './context.js'
import type { AppChecked } from '../sessions/ports.js'
import { find, givenWords, wordsTooLong } from '../find.js'
import { appsNotAsked } from '../links/linked-apps.js'

const appCall = (action: string, args: Parameters<typeof call>[2] = {}) => call('app', action, args)

/** app find: the session's apps and those it can use, by name and description; or one app's tools */
async function findApps(args: { words?: string | string[]; app?: string }, ctx: ToolContext): Promise<ToolOutput> {
  if (wordsTooLong(args.words)) return wordsRefused('listed')
  const words = givenWords(args.words)
  const live = ctx.apps.live(ctx.sessionId)
  await live?.ready?.()
  const own = live?.current() ?? []
  if (args.app) {
    const reached = namedApp(own, args.app) ?? (await attached(args.app, ctx))
    const entry = reached && !('error' in reached) ? reached : undefined
    if (!entry || !live) return unusable('found', args.app, reached, ctx)
    const tools = await live.tools(entry.server)
    const help = tools.find((t) => t.name === 'help')
    const here = namedApp(own, args.app) ? ' (this project)' : ''
    return toolDone(`${entry.name}${here}, ${tools.length} tools.${help ? ' It has a help tool: call it first for which tool does what.' : ''}\n${appToolsText(entry.name, tools)}`, {
      next: `${appCall('call', { app: entry.name, tool: help ? 'help' : '…' })}.`,
    })
  }
  const more = await ctx.apps.find(ctx.sessionId, words)
  const others = more.ok ? more.apps.filter((a) => !own.some((o) => o.name === a.ref)) : []
  const rows = [
    ...own.map((a) => ({ name: a.name, what: [a.title, a.description].filter(Boolean).join(': '), where: 'yours' })),
    ...others.map((a) => ({ name: a.ref, what: [a.name, a.description].filter(Boolean).join(': '), where: a.project === null ? "the person's own" : `project ${a.project}${a.machine ? ` on ${a.machine}` : ''}` })),
  ]
  const listed = find(words, rows, (r) => [r.name, r.what, r.where])
  const away = more.ok ? (more.away ?? []).map((m) => `${trustedJsonText(m.name)} ${appsNotAsked(m.why)}.`) : [more.error]
  const [first] = listed
  if (!first) return toolDone(['No app matches.', ...away].join('\n'), { next: `${appCall('guide')} says how to build one.` })
  return toolDone([...listed.map((r) => `- ${r.name} (${r.where}): ${trustedJsonText(r.what)}`), ...away].join('\n'), { next: `${appCall('find', { app: first.name })} lists its tools.` })
}

/** Why an app cannot be attached to the caller */
function notAttachableText(n: NotAttachable): string {
  switch (n.why) {
    case 'off':
      return offRefusal(n.ref)
    case 'own':
      return `${n.ref} is this project's own app; it is attached already when the project is trusted.`
    case 'untrusted':
      return `${n.ref} is in a project the person has not trusted, so it does not run.`
    case 'cannotRun':
      return `${n.ref} cannot run now (${n.status}${n.error !== null ? `: ${n.error}` : ''}).`
    case 'insideProject':
      return `${n.ref} is an app inside its project, which only that project's sessions use: mail the work to one of them, ${call('mail', 'send', { to: FILL, text: FILL })}.`
    case 'notShared':
      return `${n.ref} is not shared with other projects. Only the person can share it (Settings → Apps).`
    case 'other':
      return `${n.ref} cannot be attached to this session.`
  }
}

/** An app the session can use but has not reached yet, reached now: nothing is attached or detached by hand */
async function attached(app: string, ctx: ToolContext) {
  const r = await ctx.apps.reach(ctx.sessionId, app)
  // The host's reason (not trusted, not shared, refused by the person) is the one the caller is told
  if (!r.ok) return 'unknown' in r ? undefined : { error: 'notAttachable' in r ? notAttachableText(r.notAttachable) : r.error }
  const now = ctx.apps.live(ctx.sessionId)?.current() ?? []
  return namedApp(now, app) ?? now.find((a) => a.server === r.server)
}

/**
 * Why `app` is not one the caller can use. The host's reason (not trusted, off, not shared, refused by the person) says
 * itself what may be done, so it stands alone; only an unknown name is pointed at `find`
 */
async function unusable(verb: string, app: string, reached: { error: string } | object | undefined, ctx: ToolContext): Promise<ToolOutput> {
  if (reached && 'error' in reached && typeof reached.error === 'string') return toolRefusal(verb, reached.error)
  // An unknown name runs nothing and shows the apps named like it, as an unknown project or session does (design §3, W24)
  const more = await ctx.apps.find(ctx.sessionId)
  const names = [...(ctx.apps.live(ctx.sessionId)?.current() ?? []).map((a) => a.name), ...(more.ok ? more.apps.map((a) => a.ref) : [])]
  const like = find(app, names, (n) => [n])
  return toolRefusal(verb, `no app is named ${trustedJsonText(app)}.${like.length ? ` Apps with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`, `${appCall('find')} lists them.`)
}

/** A call past its bound, left running (session-apps.ts): its run id and the run_status call that gives its result */
const stillRunningText = (waitMs: number, app: string, runId: string) =>
  `This call is still running (past ${Math.round(waitMs / 1000)} s). Run id: ${runId}\n` +
  `The call has not stopped and carries on. Do not call it again: ${appCall('call', { app, tool: RUN_STATUS_TOOL, input: { run_id: runId } })} gives its result.`

async function callApp(args: { app: string; tool: string; input?: Record<string, unknown> }, ctx: ToolContext): Promise<ToolOutput> {
  const live = ctx.apps.live(ctx.sessionId)
  await live?.ready?.()
  const reached = namedApp(live?.current() ?? [], args.app) ?? (await attached(args.app, ctx))
  const entry = reached && !('error' in reached) ? reached : undefined
  if (!entry || !live) return unusable('called', args.app, reached, ctx)
  const out = toolOutputOf(await live.call(entry.server, args.tool, args.input ?? {}, { ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.callId ? { callId: ctx.callId } : {}), ...(ctx.waitMs ? { waitMs: ctx.waitMs } : {}) }))
  const runId = out.structuredContent?.status === 'running' ? out.structuredContent.runId : undefined
  const still = typeof runId === 'string' && ctx.waitMs ? stillRunningText(ctx.waitMs, entry.name, runId) : null
  const r = still === null ? out : { ...out, text: still, content: [{ type: 'text', text: still }] }
  const from = quote(r.text, entry.name)
  return { ...r, text: from, ...(r.content ? { content: [{ type: 'text', text: from.split('\n')[0] }, ...r.content] } : {}) }
}

/** What a check found (design §13 W24): its problems, then the step after them */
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
      ? `Next: fix them and call ${appCall('check')} again; when it reports none, tell the person in one line what changed.`
      : 'Next: tell the person in one line what changed.',
  ].join('\n')
}

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'find',
    summary: "the apps you can use. With app: that app's tools.",
    args: z.object({ words: findWords().optional(), app: z.string().optional().describe("one app's name, as find lists it: its tools and their arguments") }),
    run: (a, ctx) => findApps(a, ctx),
  }),
  action({
    name: 'call',
    summary: "run one of an app's tools.",
    args: z.object({ app: z.string().describe("the app's name, as find lists it"), tool: z.string().describe("the tool's name, as find {app} lists it"), input: z.record(z.string(), z.unknown()).optional().describe("the tool's arguments") }),
    example: { app: 'project-board', tool: 'help', input: {} },
    run: (a, ctx) => callApp(a, ctx),
  }),
  action({
    name: 'guide',
    summary: 'how to build or change an app. Read it before you do.',
    args: z.object({}),
    run: (_a, ctx) => ({ text: appGuide(ctx.guide(), appPlaces()) }),
  }),
  action({
    name: 'check',
    summary: 'restart an app you can edit and report its problems. With no app: the app in this folder.',
    args: z.object({ app: z.string().optional().describe('the app; the one in this folder if left out') }),
    run: async (a, ctx) => {
      const r = await ctx.apps.check(ctx.sessionId, a.app)
      // W24: an app the caller cannot edit is another project's to check
      if (r.ok) return { text: checkedText(r.checked) }
      return toolRefusal('restarted', r.text, r.notEditable ? 'ask a session in its project.' : undefined)
    },
  }),
]

export const APP_TOOL: ToolSpec<ToolContext> = {
  name: 'app',
  title: 'use and build Centralu apps',
  purpose:
    'Use this for Centralu apps: programs that run inside Centralu, with tools agents call and screens the person uses. ' +
    'Before doing by hand what an app may do (pull requests, CI, merges, releases), look for one with find.',
  actions: ACTIONS,
}
