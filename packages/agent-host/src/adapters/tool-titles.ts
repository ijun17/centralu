import { appServerName, centraluServer, type NormalizedEvent, type ToolSummary } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from './contract/tool-contract.js'
import { jsonObject, str, trimmed, type Obj } from '../kernel/json-value.js'

/**
 * Whether an MCP call is one of Centralu's own tools (#843): Claude names it `mcp__centralu__<tool>`, Codex by its
 * server and tool, where an item with no server named is taken as Centralu's (a call made from inside `exec`). Both
 * check the server: taking `sessions` or `centralu` from any server would title and re-read another server's tool
 * of the same name as Centralu's.
 */
export function isCentraluTool(call: { name: string } | { server: string; tool: string }, tool: string): boolean {
  if ('name' in call) return call.name === `mcp__${CENTRALU_MCP_NAME}__${tool}`
  return call.tool === tool && (!call.server || call.server === CENTRALU_MCP_NAME)
}

/**
 * The command a `centralu` call runs (#512) and its arguments, from the call's arguments `{action, args}`, where `args` is
 * an object or JSON text of one. A card is titled as the command it stands for, by
 * the same rule for a Claude call and a Codex item (each kept a copy of it). Null when it names no command, which
 * leaves the card as the call.
 */
export function centraluRunCommand(args: Obj): { command: string; args: Obj } | null {
  const command = str(args.action).trim()
  if (command === 'help' || !/^[a-z]+(?:_[a-z]+)*$/.test(command)) return null
  return { command, args: jsonObject(args.args) }
}

/**
 * The first line of a text, cut at `max` characters with ` …` when anything was left out: an agent card's title from
 * its prompt (#98, #222), a subagent's step, a child agent's description.
 */
export function firstLine(text: string, max = 200): string {
  const lines = text.split('\n')
  const first = lines[0] ?? ''
  return first.slice(0, max) + (lines.length > 1 || first.length > max ? ' …' : '')
}

/**
 * One line of a subagent's step — appended to that agent card's live output (#98).
 *
 * Uses the same title rule as the parent's own card (`toolSummary`), but with the tool name
 * prepended: Bash's title is the full command text, so without the name what remains is what was
 * typed, not what it actually did. A multi-line command (a heredoc) only keeps its first line —
 * the card's tail is three lines, so a single command would otherwise take up the whole thing.
 */
export function stepLine(s: ToolSummary): string {
  const head = firstLine(s.title)
  return head === s.tool || head.startsWith(`${s.tool}:`) ? head : `${s.tool}: ${head}`
}

/**
 * What each action of Centralu's tools does, in words (#730, #2633): the card's label. `help` and an action not named here
 * read as the tool's name (`centraluCallLabel`)
 */
const ACTION_LABELS: Record<string, Record<string, string>> = {
  mail: { read: 'Read mail', send: 'Sent mail', reply: 'Replied', handled: 'Marked mail handled' },
  // `start`: the action an older conversation's calls name (#2677), still read as a start
  sessions: {
    find: 'Looked for sessions', read: 'Read a session', create_sub: 'Started a session', create: 'Started a session', start: 'Started a session',
    stop: 'Stopped a session', archive: 'Archived a session', compact: 'Asked to compact',
  },
  app: { find: 'Looked for apps', guide: 'Read the app guide', check: 'Checked an app' },
}

/** The sessions actions that start a session, whose card is titled by its task */
const STARTS = new Set(['create_sub', 'create', 'start'])

/** A session an argument names by its id or short id, here or on a linked machine (`<machine>.<id>`); a name or a role ("parent", "person") has no chip */
const sessionAddressed = (to: string | undefined): string | undefined => (to && /^[0-9a-f-]{8,}$/i.test(to.slice(to.lastIndexOf('.') + 1)) ? to : undefined)

/** The commands of the `centralu` tool, in words (#730); one not named here reads as its name (`centraluCallLabel`) */
const CENTRALU_LABELS: Record<string, string> = {
  update_centralu: 'Centralu update',
  handoff_session: 'Handed the session over',
  create_project: 'Asked to add a project',
  add_project: 'Asked to add a folder as a project',
  list_machines: 'Listed linked machines',
  add_machine: 'Asked to link a machine',
  install_machine: 'Asked to install Centralu on a machine',
  remove_machine: 'Asked to remove a machine',
  reconnect_machine: 'Reconnected a machine',
  set_machine_auto_reconnect: 'Set whether a machine reconnects by itself',
  set_machine_autostart: 'Asked to change a machine starting at boot',
  disconnect_machine: 'Disconnected a machine',
  rollback_machine: 'Asked to roll a machine back',
  uninstall_machine: 'Asked to uninstall Centralu from a machine',
  machine_activity: 'Read what a machine is running',
  list_ssh_hosts: 'Listed the ssh config hosts',
  get_preferences: 'Read the preferences',
  set_preferences: 'Changed preferences',
  apply_agent_versions: 'Moved idle sessions to the new agent CLI',
  list_archive: 'Listed the session archive',
  restore_subagent_steps: 'Restored from the session archive',
  archive_subagent_steps: 'Moved subagent steps to the session archive',
  delete_session: 'Moved a session to the session archive',
  rename_session: 'Renamed a session',
  clear_background_tasks: 'Cleared the ended background tasks of a session',
  agent_status: 'Read the state of the agent CLIs',
  agent_models: 'Listed the models of an agent CLI',
  project_git_status: 'Read the git state of a project',
  search_project_files: 'Searched the files of a project',
  list_app_versions: 'Listed the versions of an app',
  restore_app_version: 'Restored an app to a version',
  restart_app: 'Restarted an app',
  list_app_runs: 'Listed the runs of an app',
  list_app_errors: 'Listed the errors of an app',
  app_usage: 'Read the agent use of an app',
  remove_app: 'Asked to remove an app',
  delete_archived: 'Asked to delete from the session archive for good',
  delete_all_archived: 'Asked to delete all archived sessions',
  propose_mcp_server: 'Proposed an MCP server',
  propose_skill: 'Proposed a skill',
}

/**
 * A call to one of Centralu's own servers, as its card shows it (#730): the mark (`ToolSummary.centralu`), what the
 * call does in words, and a title that reads as the argument a person follows the call by (the job an agent was
 * given, the project asked, the text sent) rather than its raw arguments. The session it names rides apart, so the
 * card can open it. A tool with nothing to say keeps the title it has. Null for any other server.
 */
export function centraluMark(server: string, tool: string, args: Record<string, unknown>): { centralu: NonNullable<ToolSummary['centralu']>; title?: string } | null {
  const origin = centraluServer(server)
  // An `app-<id>` server is never ours (#2231): apps are reached through the `app` tool, so such a server is the
  // repository's or the person's own, and its calls are not marked as an app's
  if (!origin || origin.app) return null
  const action = trimmed(args.action)
  if (tool === 'app' && action === 'call') return appMark(args)
  const a = jsonObject(args.args)
  const sessionId = tool === 'mail' ? (action === 'send' ? sessionAddressed(trimmed(a.to)) : undefined) : tool === 'sessions' ? sessionAddressed(trimmed(a.sessionId)) : (trimmed(args.sessionId) ?? trimmed(a.sessionId))
  const base = { tool, ...(sessionId ? { sessionId } : {}) }
  const text = (v: unknown) => {
    const t = trimmed(v)
    return t ? firstLine(t, 160) : undefined
  }
  const label = ACTION_LABELS[tool] ? (action && ACTION_LABELS[tool][action]) : CENTRALU_LABELS[tool]
  let title: string | undefined
  if (tool === 'mail' && (action === 'send' || action === 'reply')) title = text(a.text)
  else if (tool === 'sessions' && action && STARTS.has(action)) {
    const how = [trimmed(a.tool), trimmed(a.difficulty)].filter(Boolean).join(', ')
    const job = text(a.task)
    title = job && how ? `${job} (${how})` : job
  } else if (tool === 'sessions' && action === 'find') title = trimmed(a.words)
  else if (tool === 'app' && action === 'find') title = trimmed(a.app) ?? trimmed(a.words)
  else if (tool === 'app' && action === 'check') title = trimmed(a.app)
  // A command of the `centralu` tool, re-read as itself (`centraluRunCommand`): its arguments are the call's
  else if (tool === 'update_centralu') title = action
  // With no argument to show, the title is the words: a raw `mcp__centralu__sessions` says nothing, and a title is never empty
  title ??= label
  return { centralu: { ...base, ...(label ? { label } : {}) }, ...(title ? { title } : {}) }
}

/**
 * The app call an `app` tool call stands for (#2231): the app, tool and input of `app` action `call`, read the same way for
 * a Claude call and a Codex item; null for any other call and for a listing. The one reading of an `app` call's arguments
 * for its card (`centraluMark`) and for matching its card to the call (`SessionApps.noteCall`).
 */
export function appCallOf(call: { name: string } | { server: string; tool: string }, input: unknown): { app: string; tool: string; args: Obj } | null {
  if (!isCentraluTool(call, 'app')) return null
  const outer = jsonObject(input)
  const a = jsonObject(outer.args)
  const app = trimmed(a.app)
  const tool = trimmed(a.tool)
  return outer.action === 'call' && app && tool ? { app, tool, args: jsonObject(a.input) } : null
}

/** An `app` call's card (#2231): drawn as the app's tool (the mark names the app and its tool), titled by its input */
function appMark(args: Obj): { centralu: NonNullable<ToolSummary['centralu']>; title?: string } {
  const call = appCallOf({ server: CENTRALU_MCP_NAME, tool: 'app' }, args)
  if (!call) return { centralu: { tool: 'app', label: 'Called an app' } }
  const shown = Object.keys(call.args).length ? firstLine(JSON.stringify(call.args), 160) : undefined
  return { centralu: { tool: call.tool, app: call.app }, ...(shown ? { title: shown } : {}) }
}

/**
 * An app's mark stays only on an `app` call naming an app this session has (#730, #2231): the agent may name one it
 * does not have, and that call is refused, not the app's. `attached` is the session's app server names. Applied where each
 * session emits, on its own calls and its subagents' steps; `attached` is read only for a marked app call.
 */
export function keepAttachedAppMarks(e: NormalizedEvent, attached: () => Iterable<string>): NormalizedEvent {
  const stray = (s: ToolSummary): ToolSummary | null => {
    if (!s.centralu?.app) return null
    // The name the agent wrote, or the server name earlier turns used (`namedApp`)
    const server = appServerName(s.centralu.app)
    for (const a of attached()) if (a === server || a === s.centralu.app) return null
    const { centralu: _gone, ...rest } = s
    return rest as ToolSummary
  }
  if (e.type === 'tool_call') {
    const s = stray(e.summary)
    return s ? { ...e, summary: s } : e
  }
  if (e.type === 'subagent_event' && e.step.type === 'tool_call') {
    const s = stray(e.step.summary)
    return s ? { ...e, step: { ...e.step, summary: s } } : e
  }
  return e
}
