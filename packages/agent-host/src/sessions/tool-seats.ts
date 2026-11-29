import { z } from 'zod'
import type { ToolProfile } from '../apps/contract.js'
import type { GuideSeats, GuideTool } from './app-guide.js'
import { trustedJsonText } from './tool-answers.js'
import {
  AGENT_TOOLS,
  APP_ACCESS_TOOLS,
  APP_TOOLS,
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
  SESSIONS_TOOLS,
  type AgentToolName,
  type AppAccessToolName,
  type CompactToolName,
  type MailToolName,
  type CentraluToolName,
} from './tool-definitions.js'
import { REPLACED_BY_SESSIONS, sessionsInstructions, skillSeat } from './skill-sessions.js'

/** A tool `sessions` stands for, on a seat served `sessions` instead */
const replaced = (profile: ToolProfile, name: string) => skillSeat(profile) && (REPLACED_BY_SESSIONS as readonly string[]).includes(name)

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
 *     profile, the same gates the command has as a tool.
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
 * Which commands are rare, per seat. The Assistant's alone: the other directing seats carry a few tools each, all of them
 * their reason to exist. A command is rare when it is asked for a few times in a seat's life and its definition is a large
 * share of every request; the instructions name each (or the words to look for with centralu_commands), which is what a
 * model that cannot see it goes looking with. Which are in and out, with the measures: docs/tool-cost.md "The Assistant's rare commands".
 */
export const RARE_COMMANDS: Partial<Record<ToolProfile, readonly CommandName[]>> = {
  assistant: [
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
  ],
}

/** The commands this seat reaches through centralu_run in this tier: never one its profile does not allow */
export function commandsFor(profile: ToolProfile | 'human', tier: RareTier = rareTier): CommandName[] {
  if (tier !== 'commands' || profile === 'human') return []
  return (RARE_COMMANDS[profile] ?? []).filter((n) => baseAllows(profile, n) && !replaced(profile, n))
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
  profile: ToolProfile | 'human' | null,
  tool: string,
  args: Record<string, string | number | boolean | typeof FILL>,
  tier: RareTier = rareTier,
): string | undefined {
  if (profile === null || profile === 'human') return undefined
  const value = (v: string | number | boolean | typeof FILL) => (v === FILL ? '…' : typeof v === 'string' ? trustedJsonText(v) : JSON.stringify(v))
  const entries = Object.entries(args)
  if ((commandsFor(profile, tier) as string[]).includes(tool)) {
    return `centralu_run(command="${tool}", args={${entries.map(([k, v]) => `${k}: ${value(v)}`).join(', ')}})`
  }
  if (!profileAllows(profile, tool, tier)) return undefined
  return `${tool}(${entries.map(([k, v]) => `${k}=${value(v)}`).join(', ')})`
}

/**
 * `callForm`, or the plain call when the seat is not known or not given the tool: what an answer that tells its reader
 * to make a call writes. The Assistant reaches start_agent and agent_session only through centralu_run in the
 * `commands` tier, so an answer that named them bare sent it to a refusal first (#850).
 */
export function namedCall(
  profile: ToolProfile | 'human' | null,
  tool: string,
  args: Record<string, string | number | boolean | typeof FILL>,
  tier: RareTier = rareTier,
): string {
  const value = (v: string | number | boolean | typeof FILL) => (v === FILL ? '…' : typeof v === 'string' ? trustedJsonText(v) : JSON.stringify(v))
  return callForm(profile, tool, args, tier) ?? `${tool}(${Object.entries(args).map(([k, v]) => `${k}=${value(v)}`).join(', ')})`
}

/**
 * For an answer that names tools in prose: how this seat runs those it reaches only as commands, as one sentence ('' when
 * it calls them all directly, or is not known). A prose name the seat copies bare is refused as "Not a tool" (#850).
 */
export function commandsSentence(profile: ToolProfile | 'human' | null, tools: readonly string[], tier: RareTier = rareTier): string {
  if (profile === null) return ''
  const commands = commandsFor(profile, tier) as string[]
  const named = tools.filter((t) => commands.includes(t))
  if (!named.length) return ''
  const list = named.join(' and ')
  return `${list} ${named.length === 1 ? 'is one' : 'are'} of this session's commands: centralu_run(command="${named[0]}", args={…}) runs ${named.length === 1 ? 'it' : 'each'}.`
}

/**
 * The refusal of a tool this seat was not given (#69). A name that is one of the seat's rare commands in the
 * `commands` tier says how it runs (#850): the model named it bare, most likely from words that did.
 */
export function notAToolText(profile: ToolProfile | 'human', name: string, tier: RareTier = rareTier): string {
  const refused = `Not a tool of this session: ${name}`
  if (!(commandsFor(profile, tier) as string[]).includes(name)) return refused
  return `${refused}. It is one of this session's commands: centralu_run(command="${name}", args={…}) runs it, and centralu_help(command="${name}") gives its arguments.`
}

/**
 * Whether this profile allows the tool — both exposure (schemas) and execution (run) are decided by this.
 *
 * In the `commands` tier a rare command is not a tool of the seat: it is refused by name, as any tool the
 * seat was not shown, and runs only through centralu_run, which `commandsFor` gates with the same rule.
 */
export function profileAllows(profile: ToolProfile, name: string, tier: RareTier = rareTier): boolean {
  if (COMMAND_TOOLS.some((t) => t.name === name)) return commandsFor(profile, tier).length > 0
  if ((commandsFor(profile, tier) as string[]).includes(name)) return false
  return baseAllows(profile, name)
}

/**
 * The seats that hold a capability (#2162), the one answer for the tool lists (`baseAllows`), who mail is for
 * (`MailSessions.canReadMail`) and who may attach apps (`SessionAppWiring`). The mailbox is an ordinary session's and
 * the Assistant's, which owns the threads send_to_session opens and runs it as a command; a coordinator, a builder and
 * an app's agent are not parties of it (#1347); the Assistant's child is, to write to its parent (#2577). The app-access
 * tools are a reader's, and the Assistant's for the root apps it attaches when it needs one (#1205). The reader set's
 * read tools (read_session lists with no id) are a reader's and a helper's.
 */
const SEATS_WITH: Record<'mail' | 'apps' | 'readerSet', readonly ToolProfile[]> = {
  mail: ['reader', 'assistant', 'helper'],
  apps: ['reader', 'assistant'],
  readerSet: ['reader', 'helper'],
}

/** Whether this seat holds the capability (`SEATS_WITH`); no seat, and the person, hold none */
export function seatHas(profile: ToolProfile | 'human' | null, capability: keyof typeof SEATS_WITH): boolean {
  return profile !== null && profile !== 'human' && SEATS_WITH[capability].includes(profile)
}

/** The profile rule itself, whatever the tier: who may use which of Centralu's commands */
function baseAllows(profile: ToolProfile, name: string): boolean {
  if (SESSIONS_TOOLS.some((t) => t.name === name)) return skillSeat(profile)
  if (replaced(profile, name)) return false
  /*
   * A session's own apps (#2231): every profile that decision 4 gives apps reaches them through this one tool. The helper is
   * given none (`givesApp`: no project, not the Assistant) and attaches none, so the tool would only ever list nothing
   */
  if (APP_TOOLS.some((t) => t.name === name)) return profile !== 'helper'
  if (MAIL_TOOLS.some((t) => t.name === name)) return seatHas(profile, 'mail')
  if (APP_ACCESS_TOOLS.some((t) => t.name === name)) return seatHas(profile, 'apps')
  // The Assistant's child (#2577): the reader's read tools and compact_self; nothing that updates, delegates or starts
  if (profile === 'helper') return name !== 'update_centralu' && (READER_TOOLS.some((t) => t.name === name) || COMPACT_TOOLS.some((t) => t.name === name))
  if (profile === 'reader') {
    return (
      name === 'update_centralu' ||
      READER_TOOLS.some((t) => t.name === name) ||
      DELEGATE_TOOLS.some((t) => t.name === name) ||
      AGENT_TOOLS.some((t) => t.name === name) ||
      COMPACT_TOOLS.some((t) => t.name === name)
    )
  }
  // compact_self (#1451): the two long-lived seats; the reader branch above has it
  if (COMPACT_TOOLS.some((t) => t.name === name)) return profile === 'assistant'
  // ask_project is a reader's alone: every directing seat already works inside its own view. start_agent's pair (#561) is
  // the Assistant's too (#853), for children outside any project
  if (AGENT_TOOLS.some((t) => t.name === name)) return profile === 'assistant'
  if (DELEGATE_TOOLS.some((t) => t.name === name)) return false
  if (profile === 'assistant') return !(BUILDER_TOOL_NAMES as readonly string[]).includes(name)
  if (profile === 'scoped') return (SCOPED_TOOL_NAMES as readonly string[]).includes(name)
  return (BUILDER_TOOL_NAMES as readonly string[]).includes(name)
}

/**
 * The built-in tool definitions this profile is given — the one list the in-process MCP, the
 * bridge's schemas and the guide all read. The reader set (#320) has its own words; every other
 * profile is a filter over the Assistant's.
 */
export function toolDefsFor(
  profile: ToolProfile,
  tier: RareTier = rareTier,
): readonly { name: string; description: string; schema: z.ZodObject<z.ZodRawShape>; deferred?: boolean }[] {
  // `sessions` first where it is served, in the place the read tools had (exp/skill-sessions)
  const sessions = skillSeat(profile) ? SESSIONS_TOOLS : []
  if (profile === 'reader') return [...sessions, ...READER_TOOLS, ...DELEGATE_TOOLS, ...AGENT_TOOLS, ...APP_ACCESS_TOOLS, ...APP_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS].filter((t) => !replaced(profile, t.name))
  if (profile === 'helper') return [...READER_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS].filter((t) => baseAllows(profile, t.name))
  return [
    ...[...sessions, ...CENTRALU_TOOLS, ...AGENT_TOOLS, ...APP_ACCESS_TOOLS, ...APP_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS].filter((t) => profileAllows(profile, t.name, tier)),
    ...(commandsFor(profile, tier).length ? COMMAND_TOOLS : []),
  ]
}

/**
 * The tool instructions for a profile, or undefined for none; every tool gets them through `agentTextOf`
 * (agent-text.ts), so the size test measures the exact text sent. `subagentTool`: what the session's CLI calls its own subagent
 * tool (`AdapterCapabilities.subagentTool`), which the reader's first line names (#1587).
 */
export function instructionsFor(profile: ToolProfile, tier: RareTier = rareTier, appsAttached = false, subagentTool?: string): string | undefined {
  const text = seatInstructions(profile, tier, appsAttached, subagentTool)
  return text !== undefined && skillSeat(profile) ? sessionsInstructions(text) : text
}

function seatInstructions(profile: ToolProfile, tier: RareTier, appsAttached: boolean, subagentTool?: string): string | undefined {
  switch (profile) {
    case 'scoped': return SCOPED_INSTRUCTIONS
    case 'builder': return BUILDER_INSTRUCTIONS
    // With an app attached at the start, the line on repository work (#957, #992)
    case 'reader': return readerInstructions(subagentTool, appsAttached)
    // The reader's lines for the tools it has; it attaches no app, so never the line on repository work
    case 'helper': return readerInstructions(subagentTool, false, (tool) => baseAllows(profile, tool))
    default: {
      const text = assistantInstructions(subagentTool)
      return commandsFor(profile, tier).length ? `${text}\n${COMMANDS_INSTRUCTION}` : text
    }
  }
}

/**
 * The tools this profile can call **right now** — the same decision as the exposure logic
 * (centraluToolSchemas). The guide uses this when it states what each seat can do (M4 P-4):
 * writing the list out by hand would let the guide fall behind every time a tool is added or
 * removed. Read in the `resident` tier: the guide says what a seat can do, not how its tools are packed (#512).
 */
function toolsFor(profile: ToolProfile): GuideTool[] {
  return toolDefsFor(profile, 'resident').map((t) => ({ name: t.name, description: t.description }))
}

export function guideSeats(): GuideSeats {
  return { assistant: toolsFor('assistant'), scoped: toolsFor('scoped'), reader: toolsFor('reader') }
}

export function centraluToolSchemas(
  profile: ToolProfile = 'assistant',
): { name: string; description: string; inputSchema: unknown }[] {
  return toolDefsFor(profile).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.schema),
  }))
}
