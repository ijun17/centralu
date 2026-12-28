import { appServerName, type NormalizedEvent, type ToolSummary } from '@cc/protocol'
import type { EventSink } from './contract.js'
import type { SessionApps } from './contract/session-apps.js'
import { miniappCommandName, miniappNamed, MINIAPP_TOOL, CENTRALU_MCP_NAME } from './contract/tool-contract.js'
import { jsonObject, str, trimmed, type Obj } from '../kernel/json-value.js'

export type McpCall = { server: string; tool: string; args: Obj }

export type CentraluRow = McpCall & { centralu: NonNullable<ToolSummary['centralu']>; title?: string }

export function centraluRow(call: McpCall): CentraluRow | null {
  if (call.server !== CENTRALU_MCP_NAME || !call.tool) return null
  const command = call.tool === 'centralu' ? str(call.args.action).trim() : 'help'
  const ran = command === 'help' || !/^[a-z]+(?:_[a-z]+)*$/.test(command) ? call : { ...call, tool: command, args: jsonObject(call.args.args) }
  return { ...ran, ...centraluMark(ran.tool, ran.args) }
}

export function firstLine(text: string, max = 200): string {
  const lines = text.split('\n')
  const first = lines[0] ?? ''
  return first.slice(0, max) + (lines.length > 1 || first.length > max ? ' …' : '')
}

export function stepLine(s: ToolSummary): string {
  const head = firstLine(s.title)
  return head === s.tool || head.startsWith(`${s.tool}:`) ? head : `${s.tool}: ${head}`
}

const ACTION_LABELS: Record<string, Record<string, string>> = {
  mail: { read: 'Read mail', send: 'Sent mail', reply: 'Replied', handled: 'Marked mail handled' },
  sessions: {
    find: 'Looked for sessions', read: 'Read a session', create_sub: 'Started a session', create: 'Started a session', start: 'Started a session',
    stop: 'Stopped a session', archive: 'Archived a session', compact: 'Asked to compact',
  },
  [MINIAPP_TOOL]: { find: 'Looked for mini apps', guide: 'Read the mini app guide', check: 'Checked a mini app' },
}

const STARTS = new Set(['create_sub', 'create', 'start'])

const sessionAddressed = (to: string | undefined): string | undefined => (to && /^[0-9a-f-]{8,}$/i.test(to.slice(to.lastIndexOf('.') + 1)) ? to : undefined)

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
  list_miniapp_versions: 'Listed the versions of a mini app',
  restore_miniapp_version: 'Restored a mini app to a version',
  restart_miniapp: 'Restarted a mini app',
  list_miniapp_runs: 'Listed the runs of a mini app',
  list_miniapp_errors: 'Listed the errors of a mini app',
  miniapp_usage: 'Read the agent use of a mini app',
  delete_archived: 'Asked to delete from the session archive for good',
  delete_all_archived: 'Asked to delete all archived sessions',
  propose_mcp_server: 'Proposed an MCP server',
  propose_skill: 'Proposed a skill',
}

function centraluMark(called: string, args: Obj): Pick<CentraluRow, 'centralu' | 'title'> {
  const tool = miniappCommandName(called)
  const action = trimmed(args.action)
  if (tool === MINIAPP_TOOL && action === 'call') return appMark(args)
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
  else if (tool === MINIAPP_TOOL && action === 'find') title = miniappNamed(a) ?? trimmed(a.words)
  else if (tool === MINIAPP_TOOL && action === 'check') title = miniappNamed(a)
  else if (tool === 'update_centralu') title = action
  title ??= label
  return { centralu: { ...base, ...(label ? { label } : {}) }, ...(title ? { title } : {}) }
}

function appCallOf(input: unknown): { app: string; tool: string; args: Obj } | null {
  const outer = jsonObject(input)
  const a = jsonObject(outer.args)
  const app = miniappNamed(a)
  const tool = trimmed(a.tool)
  return outer.action === 'call' && app && tool ? { app, tool, args: jsonObject(a.input) } : null
}

function appMark(args: Obj): Pick<CentraluRow, 'centralu' | 'title'> {
  const call = appCallOf(args)
  if (!call) return { centralu: { tool: MINIAPP_TOOL, label: 'Called a mini app' } }
  const shown = Object.keys(call.args).length ? JSON.stringify(call.args) : undefined
  return { centralu: { tool: call.tool, app: call.app }, ...(shown ? { title: shown } : {}) }
}

export function followCentraluCalls(sink: EventSink, apps: SessionApps | undefined): EventSink {
  return (e) => {
    const call = e.type === 'tool_call' && e.summary.centralu?.app ? appCallOf(e.input) : null
    if (e.type === 'tool_call' && call) apps?.noteCall(e.callId, call.app, call.tool, call.args)
    else if (e.type === 'tool_result') apps?.callEnded(e.callId)
    sink(keepAttachedAppMarks(e, () => (apps?.current() ?? []).map((a) => a.server)))
  }
}

export function keepAttachedAppMarks(e: NormalizedEvent, attached: () => Iterable<string>): NormalizedEvent {
  const stray = (s: ToolSummary): ToolSummary | null => {
    if (!s.centralu?.app) return null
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
