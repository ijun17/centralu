import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import { addonCommandName, type ToolOutput } from '../adapters/contract/tool-contract.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { action, argsObject, withAddonArg, findWords, actionLine, requiredCall, runAction, usage, type ActionSpec, type ToolSpec } from './action-tool.js'
import { asked, toolRefusal, wordsRefused } from './answer.js'
import { call, FILL, type CallArgs } from '../kernel/call-shape.js'
import { ADDONS } from './centralu/apps.js'
import { ARCHIVE } from './centralu/archive.js'
import { AREAS, type CommandSpec } from './centralu/command.js'
import { LIMITS } from './centralu/limits.js'
import { MACHINES } from './centralu/machines.js'
import { PREFERENCES } from './centralu/preferences.js'
import { PROJECTS } from './centralu/projects.js'
import { REPORTS } from './centralu/reports.js'
import { SESSIONS } from './centralu/sessions.js'
import { UPDATES } from './centralu/updates.js'
import { sessionNamed, type ToolContext } from './context.js'
import { find, givenWords, wordsTooLong } from '../kernel/find.js'
import { MAIL_TOOL } from './mail-tool.js'
import { SESSIONS_TOOL } from './sessions-tool.js'

export const COMMANDS: readonly CommandSpec[] = [...UPDATES, ...PROJECTS, ...SESSIONS, ...ARCHIVE, ...MACHINES, ...REPORTS, ...ADDONS, ...PREFERENCES, ...LIMITS]
export const COMMAND_NAMES: readonly string[] = COMMANDS.map((c) => c.name)

const SPEC: ToolSpec<ToolContext> = {
  name: 'centralu',
  title: 'manage Centralu',
  purpose:
    "Use this to manage Centralu: updates, projects, sessions' names, stars and the archive, linked machines, add-ons' versions and runs, preferences and limits.",
  actions: COMMANDS,
}

const FIND = action({
  name: 'find',
  summary: 'commands for what you want to do. Give a list of short words, synonyms included.',
  args: z.object({ words: findWords() }),
  example: { words: ['link', 'machine', 'remote', 'ssh'] },
  run: ({ words }: { words: string | string[] }, _ctx: ToolContext) => (wordsTooLong(words) ? wordsRefused('found') : findCommands(words)),
})

export const CENTRALU_DESCRIPTION = [
  SPEC.purpose,
  'Actions:',
  `- ${actionLine(FIND)}: ${FIND.summary}`,
  '- help: the areas, one area\'s commands, or one command\'s arguments.',
  '- <command> {its args}: any command by name.',
].join('\n')

const commandNamed = (name: string) => COMMANDS.find((c) => c.name === name)
const centraluCall = (action: string, args: Parameters<typeof call>[2] = {}) => call('centralu', action, args)
const commandLine = (c: CommandSpec) => `- ${actionLine(c)}: ${c.summary}`
const searched = (c: CommandSpec) => [c.name, c.name.replace(/_/g, ' '), c.summary, c.detail, c.area, ...(c.tags ?? [])]

const OWNED_ELSEWHERE: readonly { tool: string; name: string; also?: readonly string[] }[] = [
  ...['create_sub', 'create', 'archive', 'stop', 'read'].map((name) => ({ tool: SESSIONS_TOOL.name, name })),
  { tool: SESSIONS_TOOL.name, name: 'model', also: ['effort'] },
  { tool: MAIL_TOOL.name, name: 'send' },
]
const TOOL_ACTIONS: Record<string, readonly ActionSpec<ToolContext>[]> = { [SESSIONS_TOOL.name]: SESSIONS_TOOL.actions, [MAIL_TOOL.name]: MAIL_TOOL.actions }

function ownedElsewhere(words: string | readonly string[]): string[] {
  const wanted = new Set(givenWords(words).map((w) => w.toLowerCase()))
  return OWNED_ELSEWHERE.flatMap(({ tool, name, also }) => {
    const a = TOOL_ACTIONS[tool]?.find((x) => x.name === name)
    return a && [a.name, ...(a.tags ?? [])].some((w) => wanted.has(w)) ? [`Another tool does this: ${requiredCall(tool, a, also)}: ${a.summary}`] : []
  })
}

const GONE: Record<string, string> = {
  remove_app: "An add-on goes with its project, which only the person deletes, from its menu in the sidebar. An add-on inside a project goes when its folder there is deleted.",
  forget_app_answer: `No answers to add-ons are kept: what an add-on declares runs while its project is trusted. Next: ${centraluCall('set_project_trust', { project: FILL, trusted: false })} stops a project's add-ons.`,
}

function noCommand(name: string): ToolOutput {
  const lead = `No command ${trustedJsonText(name)}.`
  const gone = Object.hasOwn(GONE, name) ? GONE[name] : undefined
  return { ...(gone ? { text: `${lead} ${gone}` } : findCommands(name, lead)), isError: true }
}

function findCommands(words: string | readonly string[], lead?: string): ToolOutput {
  const hits = find(words, COMMANDS, searched)
  const elsewhere = ownedElsewhere(words)
  const [first] = hits
  if (!first) return { text: [...elsewhere, `${lead ?? `No command matches ${typeof words === 'string' ? trustedJsonText(words) : JSON.stringify(words)}.`} The areas: ${AREAS.join(', ')}.`, `Next: ${centraluCall('help', { area: FILL })} lists one area's commands.`].join('\n') }
  const [arg] = Object.keys(first.args.shape)
  const example: CallArgs = arg ? { [arg]: FILL } : {}
  return {
    text: [
      ...elsewhere,
      `${lead ? `${lead} ` : ''}${hits.length} ${hits.length === 1 ? 'command matches' : 'commands match'}:`,
      ...hits.map(commandLine),
      `Next: ${centraluCall(first.name, example)}; its arguments: ${centraluCall('help', { action: first.name })}.`,
    ].join('\n'),
  }
}

function help(args: unknown): ToolOutput {
  const read = z.object({ area: z.string().optional(), action: z.string().optional() }).safeParse(argsObject(args))
  const { area, action } = read.success ? read.data : {}
  if (action) {
    const c = commandNamed(action.trim()) ?? commandNamed(addonCommandName(action.trim()))
    return c ? { text: usage('centralu', c) } : noCommand(action.trim())
  }
  if (area) {
    const a = AREAS.find((x) => x === area.trim().toLowerCase())
    if (!a) return { text: `No area ${trustedJsonText(area)}. The areas: ${AREAS.join(', ')}.`, isError: true }
    return { text: [`${a}:`, ...COMMANDS.filter((c) => c.area === a).map(commandLine), `One's arguments: ${centraluCall('help', { action: FILL })}.`].join('\n') }
  }
  return {
    text: [
      `centralu: ${SPEC.title}. Call a command as centralu(action="<command>", args={…}).`,
      ...AREAS.map((a) => `- ${a}: ${COMMANDS.filter((c) => c.area === a).map((c) => c.name).join(', ')}`),
      `One area's commands: ${centraluCall('help', { area: FILL })}. One command's arguments: ${centraluCall('help', { action: FILL })}.`,
    ].join('\n'),
  }
}

export async function runCentralu(ctx: ToolContext, action: string, args: unknown): Promise<ToolOutput> {
  const name = action.trim()
  if (name === 'help') return help(args)
  if (name === 'find') return runAction(SPEC, [FIND], { action: name, args }, ctx)
  if (!commandNamed(name)) {
    const renamed = addonCommandName(name)
    if (commandNamed(renamed)) return runCentralu(ctx, renamed, withAddonArg(args))
    return noCommand(name)
  }
  const raw = argsObject(args)
  const given = z.object({ sessionId: z.string() }).loose().safeParse(raw)
  if (given.success && given.data.sessionId.trim() && given.data.sessionId.trim() !== ctx.sessionId) {
    const named = sessionNamed(ctx, given.data.sessionId)
    if (!named.ok) return toolRefusal('run', named.why)
    return behindCard(ctx, name, asksFor(name, { ...given.data, sessionId: named.session.name }), (c) => runAction(SPEC, COMMANDS, { action: name, args: { ...given.data, sessionId: named.session.id } }, c))
  }
  return behindCard(ctx, name, asksFor(name, raw), (c) => runAction(SPEC, COMMANDS, { action: name, args: raw }, c))
}

function asksFor(name: string, args: unknown): string | null {
  return commandNamed(name)?.asks?.(args) ?? null
}

async function behindCard(ctx: ToolContext, name: string, asks: string | null, run: (ctx: ToolContext) => Promise<ToolOutput>): Promise<ToolOutput> {
  const cards = ctx.cards
  if (!cards || asks === null) return run(ctx)
  const own = new AbortController()
  const follow = () => own.abort(ctx.signal?.reason)
  if (ctx.signal?.aborted) follow()
  ctx.signal?.addEventListener('abort', follow, { once: true })
  let raised = () => {}
  const card = new Promise<null>((r) => (raised = () => r(null)))
  const unwatch = cards.raised(raised)
  const out = run({ ...ctx, signal: own.signal })
  try {
    const first = await Promise.race([out, card])
    if (first) return first
  } finally {
    unwatch()
    ctx.signal?.removeEventListener('abort', follow)
  }
  const told = (failed: boolean, text: string) => cards.notice(`${call('centralu', name)} ${failed ? 'failed' : 'ended'} after the person's card: ${text}`)
  void out.then((r) => told(!!r.isError, r.text), (e: unknown) => told(true, errorMessage(e)))
  return asked(asks)
}
