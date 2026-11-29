import { z } from 'zod'
import type { Seat, SeatBase } from '../apps/contract.js'
import type { GuideSeats, GuideTool } from './app-guide.js'
import { trustedJsonText } from './tool-answers.js'
import { SEATS } from './tool-profiles.js'
import {
  AGENT_BUDGET_CHARS,
  AGENT_TOOLS,
  APP_ACCESS_BUDGET_CHARS,
  APP_ACCESS_TOOLS,
  APP_BUDGET_CHARS,
  APP_TOOLS,
  COMPACT_BUDGET_CHARS,
  DELEGATE_BUDGET_CHARS,
  MAIL_BUDGET_CHARS,
  READS_BUDGET_CHARS,
  RESIDENT_BUDGET_CHARS,
  UPDATES_BUDGET_CHARS,
  BUILDER_INSTRUCTIONS,
  BUILDER_TOOL_NAMES,
  COMMAND_TOOLS,
  COMMANDS_INSTRUCTION,
  DELEGATE_TOOLS,
  MAIL_TOOLS,
  COMPACT_TOOLS,
  assistantInstructions,
  CENTRALU_TOOLS,
  READER_TOOLS,
  readerInstructions,
  SCOPED_INSTRUCTIONS,
  SCOPED_TOOL_NAMES,
  type AgentToolName,
  type AppAccessToolName,
  type CompactToolName,
  type MailToolName,
  type CentraluToolName,
} from './tool-definitions.js'

/** A command a seat may reach through centralu_run */
export type CommandName = CentraluToolName | AgentToolName | AppAccessToolName | MailToolName | CompactToolName

/**
 * How a seat's rarely used commands reach the model (#512; the comparison is in docs/tool-cost.md §9). The host runs
 * the `commands` tier (the owner's decision of 2026-10-12: no loss on Sonnet, 835 tokens fewer per assistant request,
 * and a tool list that does not grow with the commands). The `resident` tier, every tool in every request as before #512, still serves the guide (`toolsFor`) and
 * the tests that call a command by its own name (`setRareTier`, for tests only).
 *
 *   - `resident`: every tool in every request.
 *   - `commands`: the rare ones leave the tool list. Three fixed tools stand in for them (COMMAND_TOOLS):
 *     list, describe, run. The host checks a run against the command's own schema and the seat's
 *     grants, the same gates the command has as a tool.
 */
export const RARE_TIERS = ['resident', 'commands'] as const
export type RareTier = (typeof RARE_TIERS)[number]

export const DEFAULT_RARE_TIER: RareTier = 'commands'

let rareTier: RareTier = DEFAULT_RARE_TIER

/** For tests only: the host never changes tier, since the tool list a session starts with is its prompt prefix */
export function setRareTier(tier: RareTier): void {
  rareTier = tier
}

/**
 * Which commands are rare, for a seat granted `commands` (the Assistant alone: the other seats carry a few tools each, all of
 * them their reason to exist). A command is rare when it is asked for a few times in a seat's life and its definition is a large
 * share of every request; the instructions name each (or the words to look for with centralu_commands), which is what a
 * model that cannot see it goes looking with. Which are in and out, with the measures: docs/tool-cost.md "The Assistant's rare commands".
 */
export const RARE_COMMANDS: readonly CommandName[] = [
    'create_app',
    'propose_skill',
    'propose_mcp_server',
    'update_centralu',
    'answer_question',
    'handoff_session',
    'usage_history',
    'start_agent',
    'agent_session',
    'add_project',
    'list_machines',
    'add_machine',
    'install_machine',
    'remove_machine',
    'reconnect_machine',
    'set_machine_auto_reconnect',
    'set_machine_autostart',
    'disconnect_machine',
    'rollback_machine',
    'uninstall_machine',
    'machine_activity',
    'list_ssh_hosts',
    'get_preferences',
    'set_preferences',
    'apply_agent_versions',
    'list_archive',
    'restore_archived',
    'archive_subagent_steps',
    'delete_session',
    'delete_archived',
    'delete_all_archived',
    'list_projects',
    'set_project_trust',
    'list_approval_rules',
    'remove_approval_rule',
    'list_app_grants',
    'forget_app_answer',
    'revoke_project_consent',
    'share_app',
    'rename_session',
    'clear_background_tasks',
    'agent_status',
    'agent_models',
    'project_git_status',
    'search_project_files',
    'list_app_versions',
    'restore_app_version',
    'restart_app',
    'check_app',
    'list_app_runs',
    'list_app_errors',
    'app_usage',
    'remove_app',
    'set_agent_limits',
    'find_apps',
    'attach_app',
    'detach_app',
    'mail',
]

/** The commands this seat reaches through centralu_run in this tier: never one its grants do not give it */
export function commandsFor(seat: Seat | 'human' | null, tier: RareTier = rareTier): CommandName[] {
  if (tier !== 'commands' || seat === null || seat === 'human' || !has(seat, 'commands')) return []
  const granted = grantedTools(seat)
  return RARE_COMMANDS.filter((n) => granted.some((t) => t.name === n))
}

/** An argument the caller fills in itself, written `…` in a call an answer names */
export const FILL = Symbol('fill')

/**
 * The call an answer names, in the form this seat can make it (#850): the tool itself, or centralu_run when it is one of
 * the seat's rare commands in the `commands` tier; undefined when the seat cannot call it at all (and for the person,
 * who has no tools). Every answer that tells the model to call a tool names it through this: a bare name the seat
 * reaches only through centralu_run is refused as "Not a tool of this session".
 */
export function callForm(
  seat: Seat | 'human' | null,
  tool: string,
  args: Record<string, string | number | boolean | typeof FILL>,
  tier: RareTier = rareTier,
): string | undefined {
  if (seat === null || seat === 'human') return undefined
  if ((commandsFor(seat, tier) as string[]).includes(tool)) {
    return `centralu_run(command="${tool}", args={${Object.entries(args).map(([k, v]) => `${k}: ${argText(v)}`).join(', ')}})`
  }
  return seatAllows(seat, tool, tier) ? plainCall(tool, args) : undefined
}

const argText = (v: string | number | boolean | typeof FILL) => (v === FILL ? '…' : typeof v === 'string' ? trustedJsonText(v) : JSON.stringify(v))
const plainCall = (tool: string, args: Record<string, string | number | boolean | typeof FILL>) =>
  `${tool}(${Object.entries(args).map(([k, v]) => `${k}=${argText(v)}`).join(', ')})`

/**
 * `callForm`, or the plain call when the seat is not known or not given the tool: what an answer that tells its reader
 * to make a call writes. The Assistant reaches start_agent and agent_session only through centralu_run in the
 * `commands` tier, so an answer that named them bare sent it to a refusal first (#850).
 */
export function namedCall(
  seat: Seat | 'human' | null,
  tool: string,
  args: Record<string, string | number | boolean | typeof FILL>,
  tier: RareTier = rareTier,
): string {
  return callForm(seat, tool, args, tier) ?? plainCall(tool, args)
}

/**
 * For an answer that names tools in prose: how this seat runs those it reaches only as commands, as one sentence ('' when
 * it calls them all directly, or is not known). A prose name the seat copies bare is refused as "Not a tool" (#850).
 */
export function commandsSentence(seat: Seat | 'human' | null, tools: readonly string[], tier: RareTier = rareTier): string {
  const commands = commandsFor(seat, tier) as string[]
  const named = tools.filter((t) => commands.includes(t))
  if (!named.length) return ''
  const list = named.join(' and ')
  return `${list} ${named.length === 1 ? 'is one' : 'are'} of this session's commands: centralu_run(command="${named[0]}", args={…}) runs ${named.length === 1 ? 'it' : 'each'}.`
}

/**
 * The refusal of a tool this seat was not given (#69). A name that is one of the seat's rare commands in the
 * `commands` tier says how it runs (#850): the model named it bare, most likely from words that did.
 */
export function notAToolText(seat: Seat | 'human', name: string, tier: RareTier = rareTier): string {
  const refused = `Not a tool of this session: ${name}`
  if (!(commandsFor(seat, tier) as string[]).includes(name)) return refused
  return `${refused}. It is one of this session's commands: centralu_run(command="${name}", args={…}) runs it, and centralu_help(command="${name}") gives its arguments.`
}

/**
 * Whether this seat may call the tool: whether it is in the list the seat is shown (`toolDefsFor`), so what a seat sees
 * and what it may call are one answer (#2633). In the `commands` tier a rare command is not in that list: it is refused by
 * name, as any tool the seat was not shown, and runs only through centralu_run, which `commandsFor` gates.
 */
export function seatAllows(seat: Seat, name: string, tier: RareTier = rareTier): boolean {
  return toolDefsFor(seat, tier).some((t) => t.name === name)
}

/**
 * What a seat may do, each grant a set of tool definitions (`DEFS_OF`). One grant is also asked for by itself: `reads`
 * (read_session lists with no id), `mail` (who the mailbox is for, `MailSessions`), `appAccess` (who may attach apps,
 * `SessionAppWiring`), `updates`, `directing` and `commands`.
 */
export const GRANTS = ['directing', 'commands', 'members', 'check', 'reads', 'updates', 'delegate', 'agents', 'mail', 'appAccess', 'apps', 'compact'] as const
export type Grant = (typeof GRANTS)[number]

/**
 * The grants table (#2633), one row per base: what a seat may do is read here and nowhere else (this module also picks each
 * base's instructions, `instructionsFor`, and tool-profiles.ts its bundle). The Assistant directs every
 * session and runs its rare tools as commands (#512); start_agent's pair is its too (#853), for children outside any
 * project. A coordinator (#80) directs its members, a builder (M4 C-3) checks its own app. A worker reads its own
 * project's sessions (#320) and asks another project (ask_project: a directing seat already works in its own view). The
 * mailbox is the Assistant's, which owns the threads send_to_session opens, and a worker's; a coordinator and a builder
 * are not parties of it (#1347). The app-access tools are a worker's and the Assistant's, for the root apps it attaches (#1205).
 */
const BASE_GRANTS: Record<SeatBase, readonly Grant[]> = {
  assistant: ['directing', 'commands', 'agents', 'mail', 'appAccess', 'apps', 'compact'],
  coordinator: ['members', 'apps'],
  builder: ['check', 'apps'],
  worker: ['reads', 'updates', 'delegate', 'agents', 'mail', 'appAccess', 'apps', 'compact'],
}

/**
 * What the Assistant's child (#2577) is not given, whatever its base: it reads its own folder and writes to its parent, and
 * nothing that updates, delegates or starts. Given no app (`givesApp`: no project, not the Assistant) and attaching none,
 * the `app` tool would only ever list nothing.
 */
export const CHILD_WITHHOLDS = ['updates', 'delegate', 'agents', 'appAccess', 'apps'] as const satisfies readonly Grant[]

/** Whether this seat holds the grant; no seat, and the person, hold none */
export function has(seat: Seat | 'human' | null, grant: Grant): boolean {
  if (seat === null || seat === 'human') return false
  if (seat.assistantChild && (CHILD_WITHHOLDS as readonly Grant[]).includes(grant)) return false
  return BASE_GRANTS[seat.base].includes(grant)
}

type ToolDef = { name: string; description: string; schema: z.ZodObject<z.ZodRawShape>; deferred?: boolean }

/**
 * The definitions each grant gives. The worker's read tools have words of their own (READER_TOOLS, #320); the directing
 * grants are filters over the Assistant's (CENTRALU_TOOLS). `commands` gives none here: its three tools stand in for
 * the rare ones in `toolDefsFor`.
 */
const DEFS_OF: Record<Grant, readonly ToolDef[]> = {
  directing: CENTRALU_TOOLS.filter((t) => !(BUILDER_TOOL_NAMES as readonly string[]).includes(t.name)),
  commands: [],
  members: CENTRALU_TOOLS.filter((t) => (SCOPED_TOOL_NAMES as readonly string[]).includes(t.name)),
  check: CENTRALU_TOOLS.filter((t) => (BUILDER_TOOL_NAMES as readonly string[]).includes(t.name)),
  reads: READER_TOOLS.filter((t) => t.name !== 'update_centralu'),
  updates: READER_TOOLS.filter((t) => t.name === 'update_centralu'),
  delegate: DELEGATE_TOOLS,
  agents: AGENT_TOOLS,
  mail: MAIL_TOOLS,
  appAccess: APP_ACCESS_TOOLS,
  apps: APP_TOOLS,
  compact: COMPACT_TOOLS,
}

/** Every definition in the order a list is served: fixed, so a seat's prompt prefix does not move (`residentCost`) */
const SERVED_ORDER: readonly ToolDef[] = [...CENTRALU_TOOLS, ...READER_TOOLS, ...DELEGATE_TOOLS, ...AGENT_TOOLS, ...APP_ACCESS_TOOLS, ...APP_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS]

/** The definitions this seat's grants give, whatever the tier */
function grantedTools(seat: Seat): ToolDef[] {
  const granted = GRANTS.filter((g) => has(seat, g)).flatMap((g) => DEFS_OF[g])
  return SERVED_ORDER.filter((t) => granted.includes(t))
}

/**
 * The built-in tool definitions this seat is shown — the one list the in-process MCP, the bridge's schemas, the guide and
 * the call check (`seatAllows`) all read. In the `commands` tier the seat's rare commands leave it for COMMAND_TOOLS.
 */
export function toolDefsFor(seat: Seat, tier: RareTier = rareTier): readonly ToolDef[] {
  const commands = commandsFor(seat, tier) as string[]
  return [...grantedTools(seat).filter((t) => !commands.includes(t.name)), ...(commands.length ? COMMAND_TOOLS : [])]
}

/**
 * The tool instructions for a seat, or undefined for none; every tool gets them through `agentTextOf`
 * (agent-text.ts), so the size test measures the exact text sent. `subagentTool`: what the session's CLI calls its own subagent
 * tool (`AdapterCapabilities.subagentTool`), which a worker's first line names (#1587). A worker is told the lines for
 * the tools it has, and with an app attached at the start, the line on repository work (#957, #992).
 */
export function instructionsFor(seat: Seat, tier: RareTier = rareTier, appsAttached = false, subagentTool?: string): string | undefined {
  switch (seat.base) {
    case 'coordinator': return SCOPED_INSTRUCTIONS
    case 'builder': return BUILDER_INSTRUCTIONS
    case 'worker': return readerInstructions(subagentTool, appsAttached && has(seat, 'apps'), (tool) => seatAllows(seat, tool, 'resident'))
    case 'assistant': {
      const text = assistantInstructions(subagentTool)
      return commandsFor(seat, tier).length ? `${text}\n${COMMANDS_INSTRUCTION}` : text
    }
  }
}

/**
 * The tools this seat can call **right now** — the same decision as the exposure logic
 * (centraluToolSchemas). The guide uses this when it states what each seat can do (M4 P-4):
 * writing the list out by hand would let the guide fall behind every time a tool is added or
 * removed. Read in the `resident` tier: the guide says what a seat can do, not how its tools are packed (#512).
 */
function toolsFor(seat: Seat): GuideTool[] {
  return toolDefsFor(seat, 'resident').map((t) => ({ name: t.name, description: t.description }))
}

export function guideSeats(): GuideSeats {
  return { assistant: toolsFor(SEATS.assistant), coordinator: toolsFor(SEATS.coordinator), worker: toolsFor(SEATS.worker) }
}

/**
 * The ceiling for what this seat carries in every request: a directing base's row (`RESIDENT_BUDGET_CHARS`), and for a
 * worker seat the sum of its grants' ceilings, so raising one grant's raises only the seats that hold it.
 */
export function residentBudget(seat: Seat): number {
  if (seat.base !== 'worker') return RESIDENT_BUDGET_CHARS[seat.base]
  return GRANTS.filter((g) => has(seat, g)).reduce((n, g) => n + (WORKER_GRANT_BUDGET_CHARS[g] ?? 0), 0)
}

/** Each worker grant's own ceiling: a worker seat is held to the sum of those it holds, nothing subtracted */
const WORKER_GRANT_BUDGET_CHARS: Partial<Record<Grant, number>> = {
  reads: READS_BUDGET_CHARS,
  updates: UPDATES_BUDGET_CHARS,
  delegate: DELEGATE_BUDGET_CHARS,
  agents: AGENT_BUDGET_CHARS,
  mail: MAIL_BUDGET_CHARS,
  appAccess: APP_ACCESS_BUDGET_CHARS,
  apps: APP_BUDGET_CHARS,
  compact: COMPACT_BUDGET_CHARS,
}

export function centraluToolSchemas(
  seat: Seat = SEATS.assistant,
): { name: string; description: string; inputSchema: unknown }[] {
  return toolDefsFor(seat).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.schema),
  }))
}
