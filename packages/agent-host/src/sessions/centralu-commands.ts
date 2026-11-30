import { z } from 'zod'
import type { CentraluTools } from '../adapters/contract.js'
import type { ToolOutput } from '../apps/contract.js'
import { trimmed } from '../json-value.js'
import { argsObject } from '../tools/action-tool.js'
import { call, FILL } from '../tools/answer.js'
import { machineLine, type MachineRequest } from './machine-flow.js'
import { usageHistoryText } from './usage-history.js'
import type { PreferencesRequest } from './preferences-flow.js'
import type { TrashRequest } from './trash-flow.js'
import type { TrustRequest } from './trust-flow.js'
import type { AppUpkeepRequest } from './app-upkeep-flow.js'
import type { HousekeepingRequest } from './housekeeping-flow.js'
import { answeredCard, issuesText, trustedJsonText } from './tool-answers.js'
import { CENTRALU_TOOLS, COMMAND_ARGS, type CentraluToolName } from './centralu-command-defs.js'

/*
 * The Assistant's commands (the `centralu` tool, docs/agent-host/tool-profiles.md "The centralu tool"): each one's
 * handler, which renders what the host's operation answers as text for the model, and the one runner a call goes through.
 */

export { CENTRALU_MCP_NAME, proposedMcpServerNameError } from '../apps/contract.js'

/** One run of a command: the operations it reaches, the calling session, the call's own signal */
type CommandCall = { tools: CentraluTools; sessionId: string | null; signal?: AbortSignal }

type CommandArgs = { [N in CentraluToolName]: z.output<(typeof COMMAND_ARGS)[N]> }
type CommandHandlers = { [N in CentraluToolName]: (args: CommandArgs[N], call: CommandCall) => Promise<ToolOutput> | ToolOutput }

/** A command named in an answer, in the form the Assistant calls it */
const command = (name: CentraluToolName, args: Parameters<typeof call>[2] = {}) => call('centralu', name, args)

export const COMMAND_NAMES: readonly CentraluToolName[] = CENTRALU_TOOLS.map((d) => d.name)

const isCommand = (name: string): name is CentraluToolName => (COMMAND_NAMES as readonly string[]).includes(name)


const defOf = (name: CentraluToolName) => CENTRALU_TOOLS.find((d) => d.name === name)!

/** `help {command?}`: every command in one line, or one command's description and arguments */
export function commandHelp(name?: string): ToolOutput {
  if (name && isCommand(name)) {
    const args = JSON.stringify(z.toJSONSchema(COMMAND_ARGS[name].strict())).replace(/^\{"\$schema":"[^"]*",/, '{')
    return { text: `${name}: ${defOf(name).description}\nArguments (JSON schema): ${args}\nRun it with ${command(name, { '…': FILL })}.` }
  }
  const lines = COMMAND_NAMES.map((n) => `- ${n}: ${commandLine(defOf(n).description)}`)
  return { text: `${name ? `No command ${trustedJsonText(name)}. ` : ''}The commands:\n${lines.join('\n')}\nOne's arguments: ${call('centralu', 'help', { command: '…' })}.` }
}

/**
 * Runs one command: its arguments checked strictly against its schema (a key it does not take is wrong, not ignored), and a
 * wrong call answered with that schema so the next try can be right
 */
export async function runCommand(tools: CentraluTools, name: string, raw: unknown, sessionId: string | null, signal?: AbortSignal): Promise<ToolOutput> {
  if (!isCommand(name)) return { ...commandHelp(name), isError: true }
  const schema = COMMAND_ARGS[name].strict()
  const parsed = schema.safeParse(argsObject(raw, schema))
  if (!parsed.success) {
    return { text: `Wrong arguments for ${name}: ${issuesText(parsed.error)}.\n${commandHelp(name).text}`, isError: true }
  }
  return run(name, parsed.data as CommandArgs[typeof name], { tools, sessionId, ...(signal ? { signal } : {}) })
}

function run<N extends CentraluToolName>(name: N, args: CommandArgs[N], c: CommandCall): Promise<ToolOutput> {
  return Promise.resolve(HANDLERS[name](args, c))
}

const HANDLERS: CommandHandlers = {
  async update_centralu({ action }, { tools, signal }) {
    const r = tools.updateCentralu ? await tools.updateCentralu(action, signal) : { ok: false, error: 'Update checks are unavailable' }
    if (action === 'apply') {
      if (!r.ok) return { text: `Centralu update was not applied: ${r.error ?? 'unavailable'}`, isError: true }
      const v = r.relaunched?.version
      return {
        text:
          `Centralu is relaunching${v ? ` into ${v}` : ' into the installed build'}. Running agents, this one included, keep going; ` +
          'the new window then moves the agent host to the new build by itself, and a Centralu tool call still running then may be stopped and need trying again.',
      }
    }
    if (!r.ok) return { text: `Centralu update did not start: ${r.error ?? 'unavailable'}`, isError: true }
    const s = r.status
    if (!s) return { text: 'Centralu update is unavailable.', isError: true }
    // The install answers once its target is settled (#645): up to date is a result here, not a failure
    const apply = command('update_centralu', { action: 'apply' })
    const applies = `The person applies the installed build from Centralu${apply ? `, or ${apply} does` : ''}; their automatic-update setting was not changed.`
    // A check says what an install is doing or left (#2279): "is available" beside it hid a failure and a wait for npm
    // And that installing tries again (#2282): a check alone never does, while automatic retries wait out a backoff
    if (s.phase === 'failed') return { text: `Centralu update failed: ${(s.error ?? 'unknown error').replace(/\.$/, '')}. ${command('update_centralu', { action: 'install' })} tries again.` }
    if (s.phase === 'updating' || s.phase === 'waiting_for_npm') return { text: `Installing Centralu ${s.latest ?? ''}. ${applies}` }
    if (action === 'check') {
      // A release installed and waiting for a restart is not one to install again (#2130)
      if (s.phase === 'restart_required') return { text: `Centralu ${s.latest ?? ''} is installed and waits for a restart. ${applies}` }
      return { text: s.newer && s.latest ? `Centralu ${s.latest} is available.` : s.error ?? 'Centralu is up to date.' }
    }
    if (s.phase === 'restart_required') return { text: `Centralu ${s.latest ?? ''} is installed. ${applies}` }
    if (s.newer && s.latest) return { text: `Centralu ${s.latest} is available, but the install did not start.`, isError: true }
    return { text: s.error ?? 'Centralu is up to date.' }
  },

  async usage_history(args, { tools }) {
    if (!tools.usageHistory) return { text: 'This session cannot read the usage history.', isError: true }
    const days = Math.min(90, Math.max(1, Math.round(args.days !== undefined && Number.isFinite(args.days) ? args.days : 7)))
    return { text: usageHistoryText(await tools.usageHistory({ days, by: args.by ?? 'session' }), days) }
  },

  async answer_question(args, { tools }) {
    const sessionId = args.sessionId.trim()
    const text = args.text.trim()
    if (!sessionId || !text) return { text: 'Give sessionId and text: the session and your answer.', isError: true }
    const card = trimmed(args.card)
    const r = await tools.answerQuestion({ sessionId, text, ...(card ? { card } : {}) })
    if (!r.ok) return { text: r.error, isError: true }
    return { text: answeredCard(r.state === 'answered' ? r.card : '', `"${r.sessionName}" [${r.sessionId}]`) }
  },

  async create_project(args, { tools, signal }) {
    /*
     * The card is the permission (#515): the manager makes nothing until the person approves, so an instruction carried
     * in through read_session or recall reaches, at most, a card with the full path on it. An empty folder in the default
     * location holds nothing to run and sits in no one's repository, so it is made at once (#2643, `cardFor`). The
     * names come back JSON-quoted: the folder's name is whatever the model was given.
     */
    const folder = args.name ?? ''
    const git = trimmed(args.git)
    if (!folder.trim() && !git) return { text: 'Give a name — the new folder is named by it, and so is the project.', isError: true }
    const parent = trimmed(args.parent)
    const branch = git ? trimmed(args.branch) : undefined
    const source = git ? { git, ...(branch ? { branch } : {}) } : undefined
    const machine = trimmed(args.machine)
    const r = await tools.createProject({ name: folder, ...(parent ? { parent } : {}), ...(source ? { source } : {}), ...(machine ? { machine } : {}) }, signal)
    if (!r.ok) return { text: `No project was made: ${r.error}`, isError: true }
    return {
      text:
        `Made the project ${trustedJsonText(r.name)} [${r.projectId}], ${git ? `a clone of ${trustedJsonText(git)}` : 'an empty folder'} at ${trustedJsonText(r.path)}` +
        `${r.machine ? ` on ${r.machine}` : ''}. ` +
        'Start work in it with create_session (project = that id).',
    }
  },

  async add_project(args, { tools, signal }) {
    /*
     * The card is the permission (#1220), as create_project's: the manager reads the folder on its machine, refuses a
     * missing path, a file or an existing project before any card, and registers nothing until the person allows it.
     */
    const path = trimmed(args.path)
    if (!path) return { text: "Give path: the folder's full path on that machine.", isError: true }
    if (!tools.addProject) return { text: 'This session cannot add projects.', isError: true }
    const machine = trimmed(args.machine)
    const r = await tools.addProject({ path, ...(machine ? { machine } : {}) }, signal)
    if (!r.ok) return { text: `No project was added: ${r.error}`, isError: true }
    return {
      text:
        `Added the folder ${trustedJsonText(r.path)}${r.machine ? ` on ${r.machine}` : ''} as the project ${trustedJsonText(r.name)} [${r.projectId}]. ` +
        'Start work in it with create_session (project = that id).',
    }
  },

  list_machines(_args, { tools }) {
    const machines = tools.listMachines?.() ?? []
    if (!machines.length) return { text: 'No machine is linked to this computer. The person links one in Settings, Machines.' }
    return { text: `${machines.map(machineLine).join('\n')}\nPass a machine's name as machine to create_project or add_project.` }
  },

  // The machine commands (#1219): the flow writes each answer, with the machine as it is after the change
  add_machine: ({ sshTarget, name, wslDistro }, call) =>
    machineCommand({ action: 'add', sshTarget, ...(trimmed(name) ? { name: trimmed(name) } : {}), ...(trimmed(wslDistro) ? { wslDistro: trimmed(wslDistro) } : {}) }, call),
  install_machine: ({ machine, action }, call) => machineCommand({ action: action ?? 'install', machine }, call),
  remove_machine: ({ machine }, call) => machineCommand({ action: 'remove', machine }, call),
  reconnect_machine: ({ machine }, call) => machineCommand({ action: 'reconnect', machine }, call),
  set_machine_auto_reconnect: ({ machine, on }, call) => machineCommand({ action: 'auto_reconnect', machine, on }, call),
  set_machine_autostart: ({ machine, on }, call) => machineCommand({ action: 'autostart', machine, on }, call),
  disconnect_machine: ({ machine }, call) => machineCommand({ action: 'disconnect', machine }, call),
  rollback_machine: ({ machine }, call) => machineCommand({ action: 'rollback', machine }, call),
  uninstall_machine: ({ machine }, call) => machineCommand({ action: 'uninstall', machine }, call),
  machine_activity: ({ machine }, call) => machineCommand({ action: 'activity', machine }, call),
  list_ssh_hosts: (_args, call) => machineCommand({ action: 'ssh_hosts' }, call),

  // The session archive (#1219): the flow writes each answer; deleting for good waits for the person's card there
  list_archive: (_args, call) => trashCommand({ action: 'list' }, call),
  restore_archived: ({ sessionId, what }, call) => trashCommand({ action: 'restore', sessionId: sessionId.trim(), what: what ?? 'session' }, call),
  archive_subagent_steps: ({ sessionId }, call) => trashCommand({ action: 'archive_steps', sessionId: sessionId.trim() }, call),
  delete_session: ({ sessionId }, call) => trashCommand({ action: 'delete_session', sessionId: sessionId.trim() }, call),
  delete_archived: ({ sessionId, what }, call) => trashCommand({ action: 'delete', sessionId: sessionId.trim(), what: what ?? 'session' }, call),
  delete_all_archived: (_args, call) => trashCommand({ action: 'empty' }, call),

  // Trust (#1219): the flow writes each answer; trusting a project waits for the person's card there
  list_projects: (_args, call) => trustCommand({ action: 'list_projects' }, call),
  set_project_trust: ({ project, trusted }, call) => trustCommand({ action: 'project_trust', project, trusted }, call),
  list_approval_rules: ({ project }, call) => trustCommand({ action: 'list_rules', ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  remove_approval_rule: ({ id }, call) => trustCommand({ action: 'remove_rule', id }, call),
  list_app_grants: ({ app, project }, call) => trustCommand({ action: 'list_app_grants', ...(trimmed(app) ? { app: trimmed(app) } : {}), ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  forget_app_answer: ({ app, project, capability }, call) => trustCommand({ action: 'forget_app_answer', app, ...(trimmed(project) ? { project: trimmed(project) } : {}), capability }, call),
  revoke_project_consent: ({ from, to, kind }, call) => trustCommand({ action: 'revoke_consent', from, to, kind }, call),
  set_agent_limits: (changes, call) => trustCommand({ action: 'set_limits', changes }, call),
  // Housekeeping and reads (#1219, fourth slice): none asks
  rename_session: ({ sessionId, name }, call) => housekeepingCommand({ action: 'rename_session', sessionId, name }, call),
  clear_background_tasks: ({ sessionId }, call) => housekeepingCommand({ action: 'clear_background_tasks', sessionId }, call),
  agent_status: ({ tool }, call) => housekeepingCommand({ action: 'agent_status', ...(trimmed(tool) ? { tool: trimmed(tool) } : {}) }, call),
  agent_models: ({ tool }, call) => housekeepingCommand({ action: 'agent_models', tool }, call),
  project_git_status: ({ project }, call) => housekeepingCommand({ action: 'git_status', project }, call),
  search_project_files: ({ project, query, limit }, call) => housekeepingCommand({ action: 'search_files', project, query, ...(limit !== undefined ? { limit } : {}) }, call),

  // App upkeep (#1219, fourth slice): the flow writes each answer; removing an app waits for the person's card there
  list_app_versions: ({ app, project }, call) => appUpkeepCommand({ action: 'versions', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  restore_app_version: ({ app, project, id }, call) => appUpkeepCommand({ action: 'restore_version', app, id, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  restart_app: ({ app, project }, call) => appUpkeepCommand({ action: 'restart', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  check_app: ({ app, project }, call) => appUpkeepCommand({ action: 'check', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  list_app_runs: ({ app, project, limit }, call) => appUpkeepCommand({ action: 'runs', app, ...(trimmed(project) ? { project: trimmed(project) } : {}), ...(limit !== undefined ? { limit } : {}) }, call),
  list_app_errors: ({ app, project }, call) => appUpkeepCommand({ action: 'errors', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  app_usage: ({ app, project }, call) => appUpkeepCommand({ action: 'usage', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  remove_app: ({ app, project }, call) => appUpkeepCommand({ action: 'remove', app, ...(trimmed(project) ? { project: trimmed(project) } : {}) }, call),
  share_app: ({ app, project, shared }, call) => trustCommand({ action: 'share_app', app, ...(trimmed(project) ? { project: trimmed(project) } : {}), shared }, call),

  // The preferences (#1219): the flow writes each answer; set_preferences names what it did not find to change
  get_preferences: (args, call) => preferencesCommand({ action: 'get', ...(trimmed(args.themeFile) ? { themeFile: trimmed(args.themeFile) } : {}) }, call),
  apply_agent_versions: (_args, call) => preferencesCommand({ action: 'apply_agent_versions' }, call),
  set_preferences: (changes, call) =>
    Object.values(changes).some((v) => v !== undefined && !(typeof v === 'object' && Object.values(v).every((x) => x === undefined)))
      ? preferencesCommand({ action: 'set', changes }, call)
      : { text: 'Nothing to change: give at least one of theme, textSize, bodyFont, codeFont, lineHeight, idleSleepMinutes, autoUpdate, moveIdleSessionsToNewAgentCli, sendWithModifierEnter, foldedGroups, notifications, autoCompact, agentModels, themeFile, deleteThemeFile.', isError: true },

  async handoff_session(args, { tools, signal }) {
    const sessionId = args.sessionId?.trim() ?? ''
    const waitFor = trimmed(args.waitFor)
    if (!sessionId && !waitFor) return { text: 'Give sessionId: the session to hand off, from list_sessions.', isError: true }
    const { tool, mode } = args
    const instructions = args.instructions?.trim() ? args.instructions : undefined
    if (!tools.handoffSession) return { text: 'This session cannot hand sessions off.', isError: true }
    const r = await tools.handoffSession(waitFor ? { waitFor } : { sessionId, ...(tool ? { tool } : {}), ...(mode ? { mode } : {}), ...(instructions ? { instructions } : {}) }, signal)
    if (!r.ok) return { text: r.error, isError: true }
    if (r.state === 'writing') {
      const again = command('handoff_session', { waitFor: r.handle })
      return {
        text:
          `The handoff of ${trustedJsonText(r.sessionName)} [${r.sessionId}] is still running (its note is being written). ` +
          (again
            ? `Call ${again} to keep waiting; the new session starts when the note is written, whether or not you wait.`
            : `The new session starts when the note is written (handle ${trustedJsonText(r.handle)}).`),
      }
    }
    return {
      text:
        `Handed off ${trustedJsonText(r.sessionName)} [${r.from}] to a fresh ${r.tool} session [${r.sessionId}] of the same name, ` +
        `starting from a note ${r.mode === 'record' ? 'built from the record' : 'the session wrote'} (${trustedJsonText(r.path)}). ` +
        'The sessions the original started now answer to the new session, and the apps it attached are attached to it too (one it was allowed only once is not: the note says so). The original stays; removing it is the person\'s call.',
    }
  },

  async propose_skill(args, { tools }) {
    const spec = { name: args.name.trim(), content: args.content, why: args.why }
    if (!spec.name || !spec.content.trim()) {
      return { text: 'Give name and content — a procedure with no name cannot be found, and a procedure with no content is not a procedure.', isError: true }
    }
    const r = await tools.proposeSkill(spec)
    if (!r.ok) return { text: `Could not propose it — ${r.error}`, isError: true }
    return {
      text:
        `Proposed the "${spec.name}" skill. An approval card appeared on screen, and once the person approves it, it is saved and ` +
        'this session restarts — after the restart, the conversation continues and the skill is carried in the role. It has no effect at all until approved.',
    }
  },

  async propose_mcp_server(args, { tools }) {
    const spec = { name: args.name.trim(), command: args.command.trim(), args: args.args, why: args.why }
    if (!spec.name || !spec.command) {
      return { text: 'Give name and command — a proposal cannot be made without knowing what to start and how.', isError: true }
    }
    const r = await tools.proposeMcpServer(spec)
    if (!r.ok) return { text: `Could not propose it — ${r.error}`, isError: true }
    return {
      text:
        `Proposed the "${spec.name}" MCP server. An approval card appeared on screen, and once the person approves it, ` +
        `that server becomes a user-folder app and this session restarts — after the restart, the conversation continues and the app tool reaches the new tools as "${spec.name}". ` +
        'It is not installed until approved.',
    }
  },

  async create_app(args, { tools, signal }) {
    const parent = trimmed(args.parent)
    const spec = { id: args.id.trim(), name: args.name.trim(), project: trimmed(args.project), description: args.description, tool: args.tool, ...(parent ? { parent } : {}) }
    if (!spec.id || !spec.name) return { text: 'Give id and name — a folder name and a name to show the person are needed for the app to stand.', isError: true }
    const r = await tools.createApp(spec, signal)
    if (!r.ok) return { text: `Could not create it — ${r.error}`, isError: true }
    const where = spec.project ? 'project' : 'a new project of its own'
    /*
     * What comes next belongs to the building session — the Assistant does not write app code
     * (it has no hands). It tells the model to hand off what to build to that session. If the
     * session failed to start, the reason is carried through as-is.
     */
    const next = r.builder
      ? `Building session: ${r.builder.name} [${r.builder.sessionId}] — send_to_session it what to build (the person's request, exactly as given).`
      : `The building session did not start: ${r.builderError ?? 'no reason was given'} — let the person know.`
    return {
      text:
        `Created the "${spec.name}" app (${where}, id ${r.appId}): ${r.dir}\n` +
        `It is the app exactly as the template gives it (a counter). A session's app tool calls it as "${r.appId}". The app comes up the first time it is needed.\n` +
        next,
    }
  },

  async update_session_settings(args, { tools }) {
    const r = await tools.updateSessionSettings(args.sessionId, {
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.effort !== undefined ? { effort: args.effort } : {}),
      ...(args.verbosity !== undefined ? { verbosity: args.verbosity } : {}),
    })
    return {
      text: r.ok
        ? r.deferred
          ? `Changed: ${args.sessionId} — applies once the turn now running ends. Also notified the screen` // does not cut off the running turn (#164)
          : `Changed: ${args.sessionId} — also notified the screen` // no change without a trace (#30)
        : `Could not change it — ${r.error}`,
      isError: !r.ok,
    }
  },
}


/** A command's one line in centralu_commands: its description's first sentence, without emphasis or issue numbers */
function commandLine(description: string): string {
  const plain = description.replace(/\*\*/g, '').replace(/ \((?:#\d+|M4)\)/g, '')
  const end = plain.indexOf('. ')
  return end >= 0 ? plain.slice(0, end + 1) : plain
}








/** One machine command (#1219), through the seat's `machine`; a seat without it is told so */
async function machineCommand(req: MachineRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.machine) return { text: 'This session cannot change linked machines.', isError: true }
  const r = await tools.machine(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

/** One preference command (#1219), through the seat's `preferences`; a seat without it is told so */
async function preferencesCommand(req: PreferencesRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.preferences) return { text: 'This session cannot change preferences.', isError: true }
  const r = await tools.preferences(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

/** One trust command (#1219), through the seat's `trust`; a seat without it is told so */
async function trustCommand(req: TrustRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.trust) return { text: 'This session cannot change trust.', isError: true }
  const r = await tools.trust(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

/** One housekeeping or read command (#1219), through the seat's `housekeeping`; a seat without it is told so */
async function housekeepingCommand(req: HousekeepingRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.housekeeping) return { text: 'This session cannot do this housekeeping.', isError: true }
  const r = await tools.housekeeping(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

/** One app upkeep command (#1219), through the seat's `appUpkeep`; a seat without it is told so */
async function appUpkeepCommand(req: AppUpkeepRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.appUpkeep) return { text: 'This session cannot look after apps.', isError: true }
  const r = await tools.appUpkeep(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

/** One session-archive command (#1219), through the seat's `trash` (the archive was called the trash until #1404); a seat without it is told so */
async function trashCommand(req: TrashRequest, { tools, signal }: CommandCall): Promise<ToolOutput> {
  if (!tools.trash) return { text: 'This session cannot manage the session archive.', isError: true }
  const r = await tools.trash(req, signal)
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}

