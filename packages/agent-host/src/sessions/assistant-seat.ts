import { isInTurn, type Attachment, type MachineInfo, type NormalizedEvent, type PermissionPreset, type SessionInfo, type SettingsApplied, type ToolName, type UpdateStatus, type UsageHistory, type UsageHistoryBy, isAssistantKind } from '@cc/protocol'
import { projectNamed } from './project-lookup.js'
import type { AgentSessionOpts, BusyAnswer, ChildRunResult, HandoffResult, LinkedSessions, CentraluTools, RoutedCard, StartAgentOpts } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { heldLine } from '../mail/across-core.js'
import { lowestPreset, presetWithin } from './start-agent.js'
import type { ChildOwnership } from './child-ownership.js'
import type { AssistantProposals } from './assistant-proposals.js'
import type { DelegationHost } from './delegation-host.js'
import type { AppSessions } from './app-sessions.js'
import type { ProjectCreation } from './project-creation.js'
import type { MachineAnswer, MachineRequest } from './machine-flow.js'
import type { PreferencesAnswer, PreferencesRequest } from './preferences-flow.js'
import type { TrashAnswer, TrashRequest } from './trash-flow.js'
import type { TrustAnswer, TrustRequest } from './trust-flow.js'
import type { AppUpkeepAnswer, AppUpkeepRequest } from './app-upkeep-flow.js'
import type { HousekeepingAnswer, HousekeepingRequest } from './housekeeping-flow.js'
import { staleSessionHint } from './stale-session-id.js'
import { hinted, readable } from './session-reads.js'
import { NOTHING_SENT_NO_MAIL } from './remote-agents.js'

/**
 * The preset of a session create_session makes (owner decision 2026-11-05): the one named, else the seat's own. Never
 * more than the seat's own permissions (#838): a preset named above it is refused (null).
 */
function createdPreset(seat: PermissionPreset, named?: PermissionPreset): PermissionPreset | null {
  if (named === undefined) return seat
  return presetWithin(named, seat) ? named : null
}

/**
 * What the Centralu tools reach of the session manager (#428): its sessions and store, who owns whose work, and
 * the manager's own operations they call. The manager hands itself over through this (`SessionManager.seat`), so the
 * tools stay one function over a narrow surface rather than a method that sees the whole class.
 */
export type AssistantSeatHost = Pick<ProjectCreation, 'createProjectAsked' | 'askAppProject' | 'createProjectOnMachine' | 'addFolderAsked' | 'addFolderOnMachine'> &
  Pick<AppSessions, 'checkApp' | 'createApp'> & {
    /** `AppSessions.editableApp` in the session's own folder */
    editableApp: (m: SessionInfo, word?: string) => ReturnType<AppSessions['editableApp']>
  } & Pick<DelegationHost, 'projectTrusted' | 'takesSendNow' | 'mailTask' | 'linkedTasks'> & {
  /** Read when a tool runs, as every field here: what the manager holds is read now, never a copy kept from before */
  readonly store: Store
  readonly meta: ReadonlyMap<string, SessionInfo>
  readonly children: ChildOwnership
  readonly proposals: Pick<AssistantProposals, 'proposeMcpServer' | 'proposeSkill'>
  /** The links to other machines, once wired (`useLinkedReader`), else null */
  linkedReader(): LinkedSessions | null
  emit(e: NormalizedEvent): void
  updateCentraluAsked(
    sessionId: string,
    action: 'check' | 'install' | 'apply',
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string; status?: UpdateStatus; relaunched?: { version?: string } }>
  updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null; permissionPreset?: PermissionPreset },
    by: 'person' | 'assistant',
  ): Promise<SessionInfo & { applied: SettingsApplied }>
  createSession(params: { projectId: string; cwd: string; tool: ToolName | null; permissionPreset: PermissionPreset; model?: string; effort?: string; lsp?: boolean }): Promise<SessionInfo>
  firstTool(preferred?: ToolName | null): ToolName | null
  rename(sessionId: string, name: string): void
  send(sessionId: string, text: string, attachments?: Attachment[], from?: { sessionId: string; name: string }): Promise<void>
  routedCards(sessionId: string, callerId: string): RoutedCard[]
  autoBoundaryOpen(sessionId: string, boundary?: string): boolean
  /** The linked machines as `machines.list` answers them (#1220), once wired (`useMachineList`); empty without links */
  machineList(): MachineInfo[]
  /** The machine commands (#1219): `MachineFlow.run`, with the Assistant as the session its cards stand in */
  machineRequest(sessionId: string, req: MachineRequest, signal?: AbortSignal): Promise<MachineAnswer>
  /** The preference commands (#1219): `PreferencesFlow.run`, with the Assistant as the session its card stands in */
  preferencesRequest(sessionId: string, req: PreferencesRequest, signal?: AbortSignal): Promise<PreferencesAnswer>
  /** The session archive commands (#1219): `TrashFlow.run`, with the Assistant as the session its cards stand in */
  trashRequest(sessionId: string, req: TrashRequest, signal?: AbortSignal): Promise<TrashAnswer>
  /** The trust commands (#1219): `TrustFlow.run`, with the Assistant as the session its cards stand in */
  trustRequest(sessionId: string, req: TrustRequest, signal?: AbortSignal): Promise<TrustAnswer>
  /** The app upkeep commands (#1219): `AppUpkeepFlow.run`, with the Assistant as the session its card stands in */
  appUpkeepRequest(sessionId: string, req: AppUpkeepRequest, signal?: AbortSignal): Promise<AppUpkeepAnswer>
  /** The housekeeping and read commands (#1219): `HousekeepingFlow.run`, with the Assistant as the caller */
  housekeepingRequest(sessionId: string, req: HousekeepingRequest): Promise<HousekeepingAnswer>
  /** start_agent and agent_session for the Assistant (#853): the start flow, with the Assistant as the caller */
  startAgent(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult>
  agentSession(callerId: string, opts: AgentSessionOpts): Promise<ChildRunResult>
  /** handoff_session (#694): `HandoffFlow.handoff`, after this seat's own scope checks */
  handoff(
    callerId: string,
    target: SessionInfo,
    opts: { tool?: ToolName; mode?: 'record' | 'agent'; instructions?: string },
    signal?: AbortSignal,
  ): Promise<HandoffResult>
  /** usage_history (§6.2): `SessionManager.usageHistory` */
  usageHistory(p: { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy }): UsageHistory
}

/**
 * The operations a session's actions run (FR-11), built over the manager for that session; `hubView`: what a hub's window reads of
 * this host, with no calling session. Who may act on what is the role table's (tools/roles.ts), checked by the actions; what only the
 * Assistant runs is its alone here too. What a session reads of the others is session-reads.ts.
 *
 * **There is no way to reach outside the sessions this app manages.** Since it only ever looks at the manager's own metadata, it never
 * touches someone else's session made from a terminal, or files, or a project directory.
 */
export function centraluToolsFor(host: AssistantSeatHost, assistantId: string, hubView?: boolean): CentraluTools {
  /** The caller is the Assistant: what only it runs (projects, machines, preferences, the archive, trust) is refused to every other seat */
  const central = !hubView && isAssistantKind(host.meta.get(assistantId)?.kind)
  /** The links an agent seat reads and acts through; a hub's view reads none. Asked when the call runs, as links are wired late */
  const linked = () => (hubView ? null : host.linkedReader())
  /** The links, when this id names a linked machine's session */
  const remoteOf = (id: string) => {
    const reader = linked()
    return reader?.machineOf(id) ? reader : null
  }
  const scopeError = (id: string, doing: 'send' | 'act' = 'act') => hinted(`No such session: ${id}`, staleSessionHint(host, id, readable, () => true, doing))

  /**
   * Work for a linked machine's session (#82 phase 4), send_to_session's and create_session's first message (#1233): a task across the link
   * (#1948 step 6), which that machine's delivery gives the session (held while it is busy) under its own approval settings, and whose report comes
   * back to this seat as a local session's does; without `reportBack`, a note that asks for nothing back. Only this host's Assistant's
   * send_to_session is said to be for the person (`forPerson`), as its own is here (#2258)
   */
  const sendLinked = async (sessionId: string, text: string, reportBack: boolean | undefined, reader?: LinkedSessions): Promise<{ ok: boolean; error?: string; messageId?: string; busy?: BusyAnswer; held?: string }> => {
    if (!host.linkedTasks) return { ok: false, error: NOTHING_SENT_NO_MAIL }
    // Where the session stands, as its machine says now: one in a turn is answered as a busy one here is. Unknown (the read failed) says nothing of it
    const now = reader ? await reader.read(sessionId, 1).catch(() => null) : null
    const r = await host.linkedTasks.send(assistantId, sessionId, text, { origin: 'create_session', ...(reportBack ? {} : { note: true as const }) })
    if (!r.ok) return { ok: false, error: r.text }
    if (r.held) return { ok: true, messageId: r.messageId, held: `Held ${r.messageId}: ${heldLine(r.computer)}` }
    // Mailed, waiting there until it is free
    return now?.ok && isInTurn(now.state) ? { ok: true, messageId: r.messageId, busy: { state: 'mailed', sessionId, sessionName: r.to, messageId: r.messageId, ...(reportBack ? {} : { note: true as const }) } } : { ok: true, messageId: r.messageId }
  }

  const tools: CentraluTools = {
    updateCentralu: async (action, signal) => host.updateCentraluAsked(assistantId, action, signal),

    updateSessionSettings: async (sessionId, s) => {
      if (sessionId === assistantId) {
        // Changing its own settings restarts its own process — that would be suicide in the middle of a
        // tool call
        return { ok: false, error: 'The person changes its own settings' }
      }
      const remote = remoteOf(sessionId)
      if (remote) {
        // Changed there, through the router, as the window's own call would (#82 phase 4); the trace is the same
        const r = await remote.updateSettings(sessionId, s)
        if (!r.ok) return r
        host.emit({ type: 'settings_changed', sessionId, model: r.info.model, effort: r.info.effort, verbosity: r.info.verbosity, serviceTier: r.info.serviceTier })
        return { ok: true, ...(r.info.applied === 'after_turn' ? { deferred: true } : {}) }
      }
      const target = host.meta.get(sessionId)
      if (!target || !readable(target)) return { ok: false, error: scopeError(sessionId) }
      /*
       * A running turn is never blocked (#164) — applying a change used to mean an immediate
       * restart, which killed an in-progress turn, and that is why `working` was refused
       * (`waiting_approval` was missed). Now that updateSettings defers to the end of the turn, this
       * follows the same rule as the person's own path.
       */
      try {
        /*
         * **A settings change must never happen without a trace** (#30). `updateSettings` broadcasts it, marked as
         * this hand's: the screen toasts it, since to the person's eyes a value changed by a hand other than their
         * own is identical to a value quietly changing on its own.
         */
        const info = await host.updateSettings(sessionId, s, 'assistant')
        return { ok: true, ...(info.applied === 'after_turn' ? { deferred: true } : {}) }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },

    createSession: async (opts) => {
      // A linked machine's project too, by its name or qualified id (#82 phase 4): one reading for every start (`projectNamed`)
      const reader = linked()
      const named = await projectNamed((opts.project ?? '').trim(), host.store.projects.listProjects(), reader)
      if (!named.ok) return named
      const remote = 'there' in named ? [named.there] : []
      const local = 'here' in named ? [named.here] : []
      /*
       * The new session never runs with more than this seat's own permissions, and its first message is this seat's,
       * not the person's (#838). It used to be `normal` whatever the seat ran under and stored as if the person had
       * typed it, so a `safe` assistant that read a planted instruction could start a `normal` session carrying
       * it, with no card. Now it gets the preset named, or the seat's own (`createdPreset`, owner decision 2026-11-05).
       */
      const seat = host.meta.get(assistantId)
      const own = seat?.permissionPreset ?? 'safe'
      const preset = createdPreset(own, opts.preset)
      if (preset === null) {
        return {
          ok: false,
          error: `This session runs under ${own}, so it cannot create a session under ${opts.preset}. Name ${own} or lower, or ask the person to raise this session's preset.`,
        }
      }
      const sender = { sessionId: assistantId, name: seat?.name ?? 'Assistant' }
      /*
       * The first message is work this seat hands out (#1233): it is told when that turn ends unless it said not to, as
       * start_agent's caller is. It used to be a plain send, owed to nobody, and the Assistant heard nothing.
       */
      const reportBack = opts.reportBack !== false
      if (reader && remote[0]) {
        /*
         * `normal` at most on the link, as start_agent's child there (`remotePreset`): an `auto` one is carried as the
         * caller's (`fromHub`), so it runs `auto` there only while that machine's own "Allow auto from a linked computer"
         * switch is on (#1273), and `edits` never goes on the link (a build from before it refuses the start)
         */
        const r = await reader.createSession(remote[0], { tool: opts.tool, name: opts.name, preset: lowestPreset(preset, 'normal'), ...(preset === 'auto' ? { callerPreset: 'auto' as const } : {}), ...(opts.model ? { model: opts.model } : {}), ...(opts.effort ? { effort: opts.effort } : {}) })
        if (!r.ok) return r
        if (opts.firstMessage) {
          // On a linked machine as a task across the link, as send_to_session's (#1948 step 6)
          const sent = await sendLinked(r.sessionId, opts.firstMessage, reportBack)
          if (!sent.ok) return { ok: false, error: `Created ${r.sessionId} on ${remote[0].machine}, but the first instruction did not go: ${sent.error}` }
          const taskMail = reportBack && sent.messageId ? { taskMail: sent.messageId } : {}
          return { ok: true, sessionId: r.sessionId, name: r.name, ...taskMail, ...(sent.held ? { held: sent.held } : {}) }
        }
        return { ok: true, sessionId: r.sessionId, name: r.name }
      }
      const project = local[0]
      if (!project) return { ok: false, error: opts.project ? `No such project: ${opts.project}` : 'Specify a project (name or id)' }
      try {
        const info = await host.createSession({
          projectId: project.id,
          cwd: project.path,
          tool: opts.tool ?? host.firstTool(project.defaultTool),
          permissionPreset: preset,
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
          ...(opts.lsp !== undefined ? { lsp: opts.lsp } : {}),
        })
        if (opts.name) host.rename(info.id, opts.name)
        if (opts.firstMessage) await host.send(info.id, opts.firstMessage, undefined, sender)
        return { ok: true, sessionId: info.id, name: host.meta.get(info.id)?.name ?? info.name }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },

    // Only an ordinary session asks another project (#371): the Assistant, managers and coordinators already
    // direct sessions with send_to_session, inside their own view
    /*
     * Starting agents (#561): every session's (the role table says where it starts at once), the Assistant's too (#853), which hands
     * light work outside any project to a child the person can watch. A hub's view of a machine's session starts none here
     */
    startAgent: async (opts) =>
      !hubView ? host.startAgent(assistantId, opts) : { ok: false, error: "a hub's view starts no session here" },
    agentSession: async (opts) =>
      !hubView ? host.agentSession(assistantId, opts) : { ok: false, error: "a hub's view acts on no session here" },

    /*
     * Only proposes (propose-not-power). Installing and restarting only happen when the person's
     * approval click drives them through resolveMcpProposal — registering an MCP server is
     * registering arbitrary command execution, so installing it right here would turn a single
     * injected line that came in through a session read into a running process.
     */
    proposeMcpServer: async (spec) => host.proposals.proposeMcpServer(spec),

    // Skill proposal (#71) — the same rule as an MCP proposal: proposing only saves it, and it has no
    // effect until approved
    proposeSkill: async (spec) => host.proposals.proposeSkill(spec),

    // A new project (#515), behind a card in the Assistant's own slot where one is needed (`ProjectCreation.createProjectAsked`)
    createProject: async (spec, signal) => {
      const reader = linked()
      if (spec.machine && reader) {
        const machine = reader.machineNamed(spec.machine)
        if (machine) return host.createProjectOnMachine(assistantId, reader, machine, { name: spec.name, parent: spec.parent, source: spec.source }, signal)
        if (!/^this computer$/i.test(spec.machine.trim())) return { ok: false, error: `No linked machine is called ${spec.machine}; leave machine out for this computer` }
      } else if (spec.machine && !/^this computer$/i.test(spec.machine.trim())) {
        return { ok: false, error: 'No machine is linked to this computer; leave machine out' }
      }
      return host.createProjectAsked(assistantId, { name: spec.name, parent: spec.parent, source: spec.source }, signal)
    },

    /*
     * An existing folder as a project (#1220), made only once the person allows the card this raises in the
     * Assistant's own slot. The Assistant's alone, as the linked machines are; `machine` is resolved as
     * create_project resolves it.
     */
    addProject: async (spec, signal) => {
      if (!central) return { ok: false, error: 'Only the Assistant adds projects' }
      const reader = linked()
      if (spec.machine && reader) {
        const machine = reader.machineNamed(spec.machine)
        if (machine) return host.addFolderOnMachine(assistantId, reader, machine, spec.path, signal)
        if (!/^this computer$/i.test(spec.machine.trim())) return { ok: false, error: `No linked machine is called ${spec.machine}; list_machines names them, and leaving machine out means this computer` }
      } else if (spec.machine && !/^this computer$/i.test(spec.machine.trim())) {
        return { ok: false, error: 'No machine is linked to this computer; leave machine out' }
      }
      return host.addFolderAsked(assistantId, spec.path, signal)
    },

    // The linked machines (#1220): the list Settings shows, read only; the Assistant's alone
    listMachines: () => (central ? host.machineList() : []),

    // Changes to the linked machines (#1219), behind the person's card where they change a machine or this computer's reach
    machine: async (req, signal) => (central ? host.machineRequest(assistantId, req, signal) : { ok: false, error: 'Only the Assistant changes linked machines' }),

    // The preferences (#1219): the Assistant's alone, through the window's own calls
    preferences: async (req, signal) => (central ? host.preferencesRequest(assistantId, req, signal) : { ok: false, error: 'Only the Assistant changes preferences' }),

    // The session archive (#1219): the Assistant's alone; deleting for good waits for the person's card
    trash: async (req, signal) => (central ? host.trashRequest(assistantId, req, signal) : { ok: false, error: 'Only the Assistant manages the session archive' }),

    // Trust (#1219): the Assistant's alone; widening it waits for the person's card
    trust: async (req, signal) => (central ? host.trustRequest(assistantId, req, signal) : { ok: false, error: 'Only the Assistant changes trust' }),

    // Housekeeping and reads (#1219): the Assistant's alone; none asks
    housekeeping: async (req) => (central ? host.housekeepingRequest(assistantId, req) : { ok: false, error: 'Only the Assistant does this housekeeping' }),

    // App upkeep (#1219): the Assistant's alone; removing an app waits for the person's card
    appUpkeep: async (req, signal) => (central ? host.appUpkeepRequest(assistantId, req, signal) : { ok: false, error: 'Only the Assistant looks after apps' }),

    /*
     * A handoff (#694): the Assistant's alone (the profile gives it no other seat; checked here too, as this
     * object also serves a lead's and a reader's view), a session of this computer in its view. The rest of the rule
     * (which sessions, mid-turn, the person's card) is HandoffFlow's.
     */
    usageHistory: async ({ days, by }) => {
      const now = Date.now()
      return host.usageHistory({ from: new Date(now - days * 24 * 3_600_000).toISOString(), to: new Date(now + 3_600_000).toISOString(), groupBy: 'day', by })
    },
    handoffSession: async (spec, signal) => {
      if (!central) {
        console.error(`[agent-host] handoff_session by ${assistantId.slice(0, 8)} refused: not the Assistant`)
        return { ok: false, error: 'Only the Assistant hands sessions off' }
      }
      const id = spec.sessionId
      // Every refusal is logged with who asked and for which session, as the flow's are (#694 review)
      const refuse = (error: string) => {
        console.error(`[agent-host] handoff_session by ${assistantId.slice(0, 8)} of ${id.slice(0, 8)} refused: ${error}`)
        return { ok: false as const, error }
      }
      if (id === assistantId) return refuse('An Assistant does not hand itself off; the person does that.')
      if (remoteOf(id)) return refuse('That session runs on a linked machine; hand it off there.')
      const target = host.meta.get(id)
      if (!target || !readable(target)) return refuse(scopeError(id))
      return host.handoff(assistantId, target, { ...(spec.tool ? { tool: spec.tool } : {}), ...(spec.mode ? { mode: spec.mode } : {}), ...(spec.instructions ? { instructions: spec.instructions } : {}) }, signal)
    },

    // An app it can edit (design §6 "app check"), which the runtime's own gate checks
    checkApp: async (app) => {
      const self = host.meta.get(assistantId)
      const ref = self ? host.editableApp(self, app) : { refused: 'this session is gone.' }
      if ('refused' in ref) return { ok: false, text: ref.refused, ...('notEditable' in ref && ref.notEditable ? { notEditable: true as const } : {}) }
      const r = await host.checkApp(ref)
      return { ok: r.ok, text: r.text }
    },

    // Creates a new app (M4 C-1b) — a project is referenced by name or id (same as create_session). Rules
    // are enforced by the runtime's own gate
    createApp: async (spec, signal) => {
      let projectId: string | null = null
      if (spec.project) {
        // A project of this computer, read as a start reads one; an app is made only here
        const named = await projectNamed(spec.project, host.store.projects.listProjects(), null)
        if (!named.ok) return named
        if (!('here' in named)) return { ok: false, error: 'an app is made in a project of this computer.' }
        projectId = named.here.id
      } else {
        // Without a project it makes a folder and a project (#1141), asked about as create_project's folder is
        const refused = await host.askAppProject(assistantId, { id: spec.id, ...(spec.parent ? { parent: spec.parent } : {}) }, signal)
        if (refused) return { ok: false, error: refused }
      }
      try {
        const { app, builder, builderError } = await host.createApp({
          projectId,
          id: spec.id,
          name: spec.name,
          description: spec.description,
          tool: spec.tool,
          ...(projectId === null && spec.parent ? { parent: spec.parent } : {}),
        })
        return {
          ok: true,
          appId: app.appId,
          projectId: app.projectId,
          dir: app.dir,
          ...(builder ? { builder: { sessionId: builder.id, name: builder.name } } : {}),
          ...(builderError ? { builderError } : {}),
        }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },
  }
  return tools
}
