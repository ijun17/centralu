import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { action, argsObject, findWords, actionLine, requiredCall, runAction, usage, type ActionSpec, type ToolSpec } from './action-tool.js'
import { asked, toolRefusal, wordsRefused } from './answer.js'
import { call, FILL, type CallArgs } from '../kernel/call-shape.js'
import { APPS } from './centralu/apps.js'
import { ARCHIVE } from './centralu/archive.js'
import { AREAS, type CommandSpec } from './centralu/command.js'
import { LIMITS } from './centralu/limits.js'
import { MACHINES } from './centralu/machines.js'
import { PREFERENCES } from './centralu/preferences.js'
import { PROJECTS } from './centralu/projects.js'
import { SESSIONS } from './centralu/sessions.js'
import { UPDATES } from './centralu/updates.js'
import { sessionNamed, type ToolContext } from './context.js'
import { find, givenWords, wordsTooLong } from '../kernel/find.js'
import { MAIL_TOOL } from './mail-tool.js'
import { SESSIONS_TOOL } from './sessions-tool.js'

/*
 * The Assistant's `centralu` tool (docs/agent-host/tool-profiles.md "The centralu tool"): its action is a command's name,
 * so its schema has no enum and its description names the areas, never the commands, which would ride in every request.
 * find and help reach the commands; a command runs as any tool's action does.
 */

export const COMMANDS: readonly CommandSpec[] = [...UPDATES, ...PROJECTS, ...SESSIONS, ...ARCHIVE, ...MACHINES, ...APPS, ...PREFERENCES, ...LIMITS]
export const COMMAND_NAMES: readonly string[] = COMMANDS.map((c) => c.name)

const SPEC: ToolSpec<ToolContext> = {
  name: 'centralu',
  title: 'manage Centralu',
  purpose:
    "Use this to manage Centralu: updates, projects, sessions' names, stars and the archive, linked machines, apps' versions and runs, preferences and limits.",
  actions: COMMANDS,
}

/** find {words}, as the description lists it (W6) */
const FIND = action({
  name: 'find',
  summary: 'commands for what you want to do.',
  detail: 'Give a list of short words, synonyms included.',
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

const centraluCall = (action: string, args: Parameters<typeof call>[2] = {}) => call('centralu', action, args)
const commandLine = (c: CommandSpec) => `- ${actionLine(c)}: ${c.summary}`
const searched = (c: CommandSpec) => [c.name, c.name.replace(/_/g, ' '), c.summary, c.detail, c.area, ...(c.tags ?? [])]

/**
 * What another tool does, which find points to when a word is its action's name or tag (#2791, owner 11-30 #2633). `also`: an
 * optional argument the call shows besides the required ones, where those alone are refused (`model` changes nothing without one)
 */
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

/**
 * Commands for `words`, best first, each with its line, after `lead` when the call named no command; the areas when none
 * matches. Another tool's action a word names comes first: what a search here would otherwise miss
 */
function findCommands(words: string | readonly string[], lead?: string): ToolOutput {
  const hits = find(words, COMMANDS, searched)
  const elsewhere = ownedElsewhere(words)
  const [first] = hits
  if (!first) return { text: [...elsewhere, `${lead ?? `No command matches ${typeof words === 'string' ? trustedJsonText(words) : JSON.stringify(words)}. A string is matched whole: give short words in a list, synonyms included, as ${centraluCall('find', { words: ['link', 'machine', 'ssh'] })}.`} The areas: ${AREAS.join(', ')}.`, `Next: ${centraluCall('help', { area: FILL })} lists one area's commands.`].join('\n') }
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

/** help: the areas and their commands' names, one area's commands with their lines, or one command's usage */
function help(args: unknown): ToolOutput {
  const read = z.object({ area: z.string().optional(), action: z.string().optional() }).safeParse(argsObject(args))
  const { area, action } = read.success ? read.data : {}
  if (action) {
    const c = COMMANDS.find((x) => x.name === action.trim())
    return c ? { text: usage('centralu', c) } : { ...findCommands(action.trim(), `No command ${trustedJsonText(action)}.`), isError: true }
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
  // A wrong call is answered with its usage, as every action's is (W1)
  if (name === 'find') return runAction(SPEC, [FIND], { action: name, args }, ctx)
  if (!COMMANDS.some((c) => c.name === name)) return { ...findCommands(name, `No command ${trustedJsonText(name)}.`), isError: true }
  // A session is named as every tool names it, by its id as results show it: the commands take its whole id
  const raw = argsObject(args)
  const given = z.object({ sessionId: z.string() }).loose().safeParse(raw)
  if (given.success && given.data.sessionId.trim() && given.data.sessionId.trim() !== ctx.sessionId) {
    const named = sessionNamed(ctx, given.data.sessionId)
    if (!named.ok) return toolRefusal('run', named.why)
    // The card's answer names the session as the person sees it
    return behindCard(ctx, name, asksFor(name, { ...given.data, sessionId: named.session.name }), (c) => runAction(SPEC, COMMANDS, { action: name, args: { ...given.data, sessionId: named.session.id } }, c))
  }
  return behindCard(ctx, name, asksFor(name, raw), (c) => runAction(SPEC, COMMANDS, { action: name, args: raw }, c))
}

/** What a command's card asks, in its answer (W24); null for a command that raises none, or arguments that do not parse */
function asksFor(name: string, args: unknown): string | null {
  return COMMANDS.find((c) => c.name === name)?.asks?.(args) ?? null
}

/**
 * A command that raises a card answers at once (design §4 ⑤ `asked`) and its outcome comes as a Centralu notice once the
 * person answers (§12 "카드 답 알림"). It runs on a signal of its own, which follows the call's only until then: the card
 * outlives the call and stands again when the turn ends (#673)
 */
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
