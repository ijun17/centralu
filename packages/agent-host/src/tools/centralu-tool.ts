import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import type { ToolOutput } from '../apps/contract.js'
import { trustedJsonText } from '../json-value.js'
import { action, argsObject, findWords, lineOf, runAction, usage, type ToolSpec } from './action-tool.js'
import { asked, refuse, wordsRefused } from './answer.js'
import { call, FILL, type CallArgs } from '../call-shape.js'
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
import { find, wordsTooLong } from '../find.js'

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
    "Use this to manage Centralu: updates, projects, sessions' settings, stars and the archive, linked machines, apps' versions and runs, preferences and limits.",
  actions: COMMANDS,
}

/** How many commands a find lists */
const FIND_LIMIT = 5

/** find {words}, as the description lists it (W6) */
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
  `- ${lineOf(FIND)}: ${FIND.summary}`,
  '- help {area?, action?}: the areas, one area\'s commands, or one command\'s arguments.',
  '- <command> {its args}: any command by name. A command that cannot be undone asks the person first.',
  `Areas: ${AREAS.join(', ')}.`,
].join('\n')

const centraluCall = (action: string, args: Parameters<typeof call>[2] = {}) => call('centralu', action, args)
const commandLine = (c: CommandSpec) => `- ${lineOf(c)}: ${c.summary}`
const searched = (c: CommandSpec) => [c.name.replace(/_/g, ' '), c.summary, c.detail, c.area, ...(c.tags ?? [])]

/** An unknown command's name as the list of words its parts are, so a command named like any of them is offered */
const partsOf = (name: string): string[] => name.split(/[_\s]+/).filter(Boolean)

/** Commands for `words`, best first, each with its line, after `lead` when the call named no command; the areas when none matches */
function findCommands(words: string | readonly string[], lead?: string): ToolOutput {
  const hits = find(words, COMMANDS, searched, FIND_LIMIT)
  const [first] = hits
  if (!first) return { text: `${lead ?? `No command matches ${typeof words === 'string' ? trustedJsonText(words) : JSON.stringify(words)}.`} The areas: ${AREAS.join(', ')}.\nNext: ${centraluCall('help', { area: FILL })} lists one area's commands.` }
  const [arg] = Object.keys(first.args.shape)
  const example: CallArgs = arg ? { [arg]: FILL } : {}
  return {
    text: [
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
    return c ? { text: usage('centralu', c) } : { ...findCommands(partsOf(action), `No command ${trustedJsonText(action)}.`), isError: true }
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
  if (!COMMANDS.some((c) => c.name === name)) return { ...findCommands(partsOf(name), `No command ${trustedJsonText(name)}.`), isError: true }
  // A session is named as every tool names it, by its id as results show it: the commands take its whole id
  const raw = argsObject(args)
  const given = z.object({ sessionId: z.string() }).loose().safeParse(raw)
  if (given.success && given.data.sessionId.trim() && given.data.sessionId.trim() !== ctx.sessionId) {
    const named = sessionNamed(ctx, given.data.sessionId)
    if (!named.ok) return refuse('run', named.why)
    // The card's answer names the session as the person sees it
    return behindCard(ctx, name, asksFor(name, { ...given.data, sessionId: named.session.name }), (c) => runAction(SPEC, COMMANDS, { action: name, args: { ...given.data, sessionId: named.session.id } }, c))
  }
  return behindCard(ctx, name, asksFor(name, raw), (c) => runAction(SPEC, COMMANDS, { action: name, args: raw }, c))
}

/** What a command's card asks, in its answer (W24); a command that words none is named */
function asksFor(name: string, args: unknown): string {
  return COMMANDS.find((c) => c.name === name)?.asks?.(args) ?? `to allow ${name}`
}

/**
 * A command that raises a card answers at once (design §4 ⑤ `asked`) and its outcome comes as a Centralu notice once the
 * person answers (§12 "카드 답 알림"). It runs on a signal of its own, which follows the call's only until then: the card
 * outlives the call and stands again when the turn ends (#673)
 */
async function behindCard(ctx: ToolContext, name: string, asks: string, run: (ctx: ToolContext) => Promise<ToolOutput>): Promise<ToolOutput> {
  const cards = ctx.cards
  if (!cards) return run(ctx)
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
