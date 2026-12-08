import { sessionReads } from './session-reads.js'
import { InterruptionWatch, type InterruptionWatchHost } from './interruption-watch.js'
import { TurnContinue } from './turn-continue.js'
import { apiAnswers } from './api-answers.js'
import { LaunchRecords, type LaunchRecordsHost } from './launch-records.js'
import { MergeChecks, type MergeChecksHost } from './merge-checks.js'
import type { HostMachines, MachineFlowHost } from '../machines/port.js'
import type { HostPreferences, PreferencesFlowHost, UiPreferenceStoreHost } from '../preferences/port.js'
import type { ProjectCreation, TrustFlow, ProjectCreationHost, ProjectDeletionHost, ProjectRegistryHost, SessionProjects, TrustFlowHost } from '../projects/port.js'
import { windowCalls, type WindowRpc } from './window-rpc.js'
import type { HostUpdates, UpdatesAskedHost } from '../updates/port.js'
import { SessionAppWiring, type SessionAppWiringHost } from './session-app-wiring.js'
import { localApps, type LocalPortsHost } from './local-ports.js'
import { wire as wireRemote, type AcrossHost, type LinkedHostHost, type RemoteAgentsHost, type SessionRemote } from './remote/index.js'
import type { AgentTools, AppsPort, SessionsPort } from './ports.js'
import type { MailPort, MailSessionsHost, SessionMail } from '../mail/port.js'
import { SessionStarts, type SessionStartsHost } from './session-start.js'
import { SessionEvents, type SessionEventsHost } from './session-events.js'
import { TurnInputs, type TurnInputsHost } from './turn-inputs.js'
import { SessionProcesses, type SessionProcessesHost } from './session-processes.js'
import { HostTenure, type HostTenureHost } from './host-tenure.js'
import { wire as wireContext, type CompactTexts, type SessionContext } from './context/index.js'
import { ToolRegistry, type ToolRegistryHost } from './tool-registry.js'
import { LaunchInputs, type LaunchInputsHost } from './launch-inputs.js'
import { SessionLayout, type SessionLayoutHost } from './session-layout.js'
import { wire as wireAssistant, type AssistantSeatHost, type AssistantSlotHost, type SessionAssistant } from './assistant/index.js'
import { SessionSettings, type SessionSettingsHost } from './session-settings.js'
import { parseSleepSetting, SessionSleeper, storedSleepSetting } from './sleep.js'
import { ToolSignIns } from '../tool-sign-ins.js'
import type { HostUsage } from '../usage/port.js'
import { worktreesFolder } from '../data-dir.js'
import type { MachineInfo, NormalizedEvent, PresetAction, SessionInfo, ToolName } from '@cc/protocol'
import { asksAbout, UNKNOWN_PRESET, autoContinueOf, autoCompactOf, withoutToolRecord, errorMessage } from '@cc/protocol'
import { labelOf } from './transcript-view.js'
import { askChange } from './change-card.js'
import { levelsAllowed } from './levels.js'
import type { AgentAdapter, LinkedSessions, SessionHandle, SessionReads } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { inTurn } from '../idle.js'
import type { UpdateResumeFolder } from '../updates/port.js'
import type { SystemEnd } from '../lifecycle/system-end.js'
import { rpcError, sessionNotFound } from '../kernel/rpc-error.js'
import { wire as wireHandoff, type HandoffDeps, type SessionHandoff } from './handoff/index.js'
import { wire as wireChildren, type ChildrenDeps, type SessionChildren } from './children/index.js'
import { SessionTable, type SessionCore } from './session-core.js'
import { RestartPolicy, type RestartHost } from './restart-policy.js'
import { wire as wireWorktree, type SessionWorktree, type WorktreeHost } from './worktree/index.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { wire as wireCards, type HostCardsHost, type SessionCards } from './cards/index.js'
import { ExternalConversations, type ExternalConversationsHost } from './external-conversations.js'
import { SessionRecord, type SessionRecordHost } from './session-record.js'
import { ToolQueries, type ToolQueriesHost } from './tool-queries.js'
import type { AppSessionsHost, AppUpkeepFlowHost, HostApps } from '../apps/port.js'
import { wire as wireArchive, type ArchiveDeps, type HousekeepingTexts, type SessionArchive } from './archive/index.js'
import { HOUR_MS, hourFloor } from '../kernel/time-constants.js'

/**
 * What the host plugs in where it wires the ports (design §10 "의존 역전 … 호스트가 시작할 때 꽂아 줌"): each module's words, which the MCP
 * module writes (tools/), and the MCP module itself over the ports. The sessions module imports neither
 */
export type SessionsWiring<T extends AgentTools = AgentTools> = {
  texts: { parts: Pick<SessionsParts, 'startTexts' | 'remoteTexts' | 'sessionTexts' | 'projectLookupTexts' | 'creationTexts' | 'registryTexts' | 'updatesTexts' | 'mailSessionTexts' | 'localPortsTexts' | 'appCallTexts' | 'attachTexts' | 'appCheckTexts' | 'runStatusSpec' | 'archiveTexts' | 'trustTexts' | 'appUpkeepTexts' | 'preferencesTexts' | 'machineTexts'>; housekeeping: HousekeepingTexts; compact: CompactTexts }
  tools(parts: SessionsParts, ports: { sessions: SessionsPort; apps: AppsPort }): T
}

/** The modules the assembly builds over the sessions' parts, which the sessions reach in turn */
export type SessionsModules = {
  readonly projects: SessionProjects
  readonly usage: HostUsage
  readonly preferences: HostPreferences
  readonly updates: HostUpdates
  readonly machines: HostMachines
  readonly apps: HostApps
  readonly mail: SessionMail
}

/** What the sessions module is built with (docs/architecture.md §2) */
export type SessionsDeps<T extends AgentTools = AgentTools> = SessionsWiring<T> & {
  store: Store
  adapters: Map<ToolName, AgentAdapter>
  /** Where every event leaves the host, its tool record left out (#221) */
  emit: (e: NormalizedEvent) => void
  /**
   * The host's own address, and the credential for one session's bridge, asked when a session starts: the port is only decided
   * after listen(). The bridge for adapters that cannot attach to the tool in-process (Codex) comes back through this address;
   * the credential opens only that session's bridge calls (`transport/bridge-token.ts`, #382)
   */
  endpoint?: (sessionId: string) => { url: string; token: string; credential?: string } | null
  keeperOpts?: {
    /** Root under which worktrees are created: the data folder's (`worktreesFolder`) unless a test names one */
    worktreeRoot?: string
    /**
     * The data folder's list of the turns an update cut (#1618, updates/update-resume.ts): the host before this one wrote
     * it as it stopped, and each listed session this start finds mid-turn with no process is continued once
     * (`TurnContinue.wakeAfterUpdate`). This host writes it in turn when a linked hub stops it for an update (`stopForUpdate`)
     */
    updateResume?: UpdateResumeFolder
    /**
     * When the last host was told the system was ending, as it wrote it (lifecycle/system-end.ts, #1397): a session
     * in a turn the host lost, or ended by `adapter_crashed` about then, stopped because of that, and says so
     */
    systemEnd?: SystemEnd | null
  }
  /** The modules built over this one's parts, read when used */
  modules: () => SessionsModules
  /** The window's RPC as the router answers it, for the Assistant's settings commands (#1219); none until the router is made */
  window?: () => WindowRpc | null
  /** The linked machines' sessions, for the Assistant's and a trusted reader's reading tools (#82 phase 4, #984); none without links */
  linkedReader?: () => LinkedSessions | null
  /** The linked machines as `machines.list` answers (#1220), for the Assistant's list_machines; none until the links are made */
  machineList?: () => MachineInfo[]
  /**
   * The installed version of a tool as last read (#297, agent-versions.ts), or null. A process started now runs it, so a session
   * carries it as its `agentVersion` until the process reports its own; it is also what the keeper's tag records, because a
   * process the next host adopts does not report again
   */
  versionHint?: (tool: ToolName) => string | null
  /** `CC_SLEEP_AFTER_MS` as read (`sleepOverrideFrom`): a shorter quiet period before an idle session sleeps, over the setting, for probes and tests */
  sleepOverrideMs?: number | null
}

/** What the MCP module reads of the sessions besides the hosts below: the mail port its `mail` tool calls */
type ToolsParts = { mailPort: () => MailPort | null }

/** What the modules built over the sessions reach of them (`SessionsModule.parts`): every module's host type at once */
export type SessionsParts = ToolsParts & { readonly appsModule: HostApps; readonly machines: HostMachines; readonly preferences: Pick<HostPreferences, 'adoptOpenedSettings' | 'flow'>; readonly updates: Pick<HostUpdates, 'asked' | 'recordUpdateCut' | 'stoppedAtUpdate' | 'UpdateResumeLists'>; readonly usage: Pick<HostUsage, 'historyFor' | 'addRow' | 'tokensOf'>; readonly proposals: SessionAssistant['proposals']; machineList(): MachineInfo[]; readonly handoffs: Pick<SessionHandoff, 'handoffSession'>; readonly projectCreation: Pick<ProjectCreation, 'createProjectWhere' | 'addFolderWhere'>; readonly trust: TrustFlow; readonly archiveCommands: SessionArchive['trashFlow']; readonly housekeeping: SessionArchive['housekeepingFlow'] } & HandoffDeps['host'] & HostCardsHost & Pick<SessionCards, 'hostCards'> & WorktreeHost & RestartHost & ArchiveDeps['host'] & AppSessionsHost & ToolQueriesHost &
  SessionRecordHost & ExternalConversationsHost & SessionCore & ChildrenDeps['host'] & RemoteAgentsHost & InterruptionWatchHost & LaunchRecordsHost & MergeChecksHost & ProjectCreationHost & UpdatesAskedHost & UiPreferenceStoreHost & SessionAppWiringHost & LocalPortsHost & AcrossHost & SessionStartsHost & SessionEventsHost & ToolRegistryHost & ProjectRegistryHost & LaunchInputsHost & SessionLayoutHost & AssistantSlotHost & LinkedHostHost & SessionSettingsHost & MailSessionsHost & TurnInputsHost & SessionProcessesHost & HostTenureHost & TrustFlowHost & AppUpkeepFlowHost & MachineFlowHost & PreferencesFlowHost & ProjectDeletionHost

/** The sessions module as the assembly and the tests reach it */
export type SessionsModule<T extends AgentTools = AgentTools> = {
  /** The sessions this host knows and their live processes (`SessionTable`, the core's) */
  readonly table: SessionTable
  /** The sessions port the MCP module calls (design §10): this computer's sessions and the linked machines' */
  readonly sessions: SessionsPort
  /** The compaction and the context meter (sessions/context): where agents compact, a session's own request, the context notices */
  readonly context: SessionContext
  /** The agent tools this host runs: the default one, labels, accounts, whether one can start now (tool-registry.ts) */
  readonly toolRegistry: ToolRegistry
  /** The cards the host raises in a session's approval slot, the rests they were raised in, and the remembered approvals (sessions/cards) */
  readonly cards: SessionCards
  /** The sidebar order of sessions and the grid's panels (session-layout.ts) */
  readonly layout: SessionLayout
  /** What is changed on a session: settings, name, read mark, background tasks, CLI move notices (session-settings.ts) */
  readonly sessionSettings: SessionSettings
  /** start_agent on this computer, and who owns a child session's work (sessions/children) */
  readonly children: SessionChildren
  /**
   * The linked machines' sessions (sessions/remote): a linked machine's events and what a hub reads of this host (linkedHost), the
   * children start_agent starts there (remoteAgents), the sessions port across them, and the reader the assembly makes
   */
  readonly remote: SessionRemote
  /** The handoff: the window's and the Assistant's, its note, and the move of the original's children and apps (sessions/handoff) */
  readonly handoffs: SessionHandoff
  /** A stopped turn waiting for its cause to clear to be continued: an overloaded provider, the network, a usage limit (turn-continue.ts, #1693, #1415) */
  readonly turnContinue: TurnContinue
  /** What a session's process was started with, kept for the next host, and the restart a change needs (launch-records.ts) */
  readonly launches: LaunchRecords
  /** Whether worktree branches have landed on their trunk, by git or by their PR (merge-checks.ts) */
  readonly merges: MergeChecks
  /** The external app runtime as the sessions meet it: attached apps, on-demand access, the broker (session-app-wiring.ts) */
  readonly apps: SessionAppWiring
  /** The tools a session receives: its profile, its bundle, the reader's set (session-tools.ts) */
  readonly tools: T
  /** The conversations a tool keeps on its own side: listing, holders, import and catch-up (external-conversations.ts) */
  readonly externals: ExternalConversations
  /** What a session's events leave in the store: streamed messages, rows, images (session-record.ts) */
  readonly record: SessionRecord
  /** What the host asks a tool outside a turn: commands, usage, models (tool-queries.ts) */
  readonly toolQueries: ToolQueries
  /** The session archive, the purge and the person's star, and the Assistant's archive and housekeeping commands (sessions/archive) */
  readonly archive: SessionArchive
  /** A worktree session's worktree and its recovery snapshots (sessions/worktree) */
  readonly worktree: SessionWorktree
  /** A session's process brought up, for a new session or a wake, and what it launches with (session-start.ts) */
  readonly starts: SessionStarts
  /** What a session's tool says, received and settled, and what goes into its conversation (session-events.ts) */
  readonly events: SessionEvents
  /** What goes into a session's turn from outside its tool: messages, approvals, answers, a Stop, and the waits on a turn (turn-inputs.ts) */
  readonly inputs: TurnInputs
  /** A session's process: woken, switched, put to sleep, restarted, and whether it is idle (session-processes.ts) */
  readonly processes: SessionProcesses
  /** What this host takes over at its start and how it lets the sessions go: a quit, a handover, an update's stop (host-tenure.ts) */
  readonly tenure: HostTenure
  /** The Assistant: its making, its proposals and skills, the bridge's door to its tools (assistant-slot.ts) */
  readonly assistantSlot: SessionAssistant
  /** Idle sessions put to sleep (#568, sleep.ts); its clock starts once the host is ready (`start`) */
  readonly sleeper: SessionSleeper
  /** A tool a turn found signed out, told to every window at once (tool-sign-ins.ts) */
  readonly signIns: ToolSignIns
  /** Hears every event the sessions emit, after it leaves the host: moving idle sessions to a newly installed agent CLI (#297) does */
  hear(listener: (e: NormalizedEvent) => void): void
  /** What the modules built over the sessions reach of them */
  readonly parts: SessionsParts
  /** What `callerId` reads of the other sessions (session-reads.ts); `hubView`: a hub's window, with no calling session */
  sessionReads(callerId: string, hubView?: boolean): SessionReads
  /**
   * What the sessions take over at the host's start, once the modules built over them exist: the sessions the last host left, the
   * usage figures it stored, and the sweeps of what it left part way
   */
  restore(): void
  /** The start's sweep of leftover worktree folders (`WorktreeSessions.sweepLeftoverWorktrees`); never rejects */
  worktreeSweep: Promise<void>
  /**
   * PR status checker (#76, stage 3): the projects' (`SessionProjects.branchPr`) unless a test sets one, as gh is a network call a
   * test cannot measure. prPollMs is here for the same reason (a test sets it to 0)
   */
  prLookup: SessionProjects['branchPr'] | null
  prPollMs: number
}

/**
 * Session lifecycle plus persistence, built once for the host (docs/architecture.md §2). Adapters hold no state
 * (docs/agent-host/adapters/contract.md), so all state tracking and storage happens here.
 */
export function wire<T extends AgentTools>(deps: SessionsDeps<T>): SessionsModule<T> {
  const { store, adapters, modules } = deps
  const keeperOpts = deps.keeperOpts ?? {}
  /*
   * Every event leaves the host here, and a tool's whole record does not leave with it (#221): the store keeps a
   * call's `input` and a result's `output`, and the UI and the apps get the card. One `cat` of a large file would
   * otherwise go to every window and sit in the reconnect log (transport/event-log.ts).
   */
  const heard: ((e: NormalizedEvent) => void)[] = []
  const emit = (full: NormalizedEvent): void => {
    const e = withoutToolRecord(full)
    deps.emit(e)
    for (const listener of heard) listener(e)
  }
  const worktreeRoot = keeperOpts.worktreeRoot ?? worktreesFolder()
  const table = new SessionTable()
  const { handles, meta } = table
  /** The startup repair of recovery folders an interrupted purge left aside (#647) */
  let recoveryRepair: Promise<void> = Promise.resolve()

  /**
   * What the modules built over the sessions reach of them (#428), one object for all of them. Each module's own host type
   * (`HandoffFlowHost`, `HostCardsHost`, `RemoteAgentsHost`, …) picks what it may use; this is the one place that says how each
   * name reaches the sessions. Its fields are getters or calls, read when used and never kept: what they read is made below
   */
  const parts: SessionsParts = {
    get adapters() {
      return adapters
    },
    interrupt: (id) => inputs.interrupt(id),
    mailPort: () => modules().mail.view.hooks?.mail ?? null,
    roleMoved: (toId) => modules().mail.view.hooks?.roleMoved?.(toId),
    compactEvent: (e, ended) => {
      try {
        context.selfCompaction.observe(e, ended)
      } catch (err) {
        console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
      }
      try {
        context.contextNudges.observe(e)
      } catch (err) {
        console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
      }
    },
    applyStateHint: (...a) => events.applyStateHint(...a),
    get appsHub() {
      return apps.appsHub
    },
    get appSessions() {
      return modules().apps.sessions
    },
    get appsModule() {
      return modules().apps
    },
    get machines() {
      return modules().machines
    },
    get preferences() {
      return modules().preferences
    },
    get updates() {
      return modules().updates
    },
    get apps() {
      return apps
    },
    askHost: (...a) => cards.hostCards.askHost(...a),
    askChange: (card) => askChange(cards.hostCards, card),
    levelsAllowed,
    isAppAgentSession: (m) => apps.isAppAgentSession(m),
    presetAsks: (...a) => presetAsks(...a),
    backgroundTasksKey: (...a) => launches.backgroundTasksKey(...a),
    mailTask: (...a) => modules().mail.view.mailTask(...a),
    appMail: (...a) => modules().mail.view.appMail(...a),
    stoppedBy: (id, by) => {
      const address = modules().mail.view.addressOf(by)
      if (address) modules().mail.view.stoppedBy(id, address)
    },
    get linkedMail() {
      return modules().mail.view.linkedMail
    },
    get usage() {
      return modules().usage
    },
    get cacheLedger() {
      return modules().usage.ledger
    },
    get usageRecorder() {
      return modules().usage.recorder
    },
    forgetUsage: (id) => {
      modules().usage.recorder.forget(id)
      modules().usage.ledger.forget(id)
    },
    usageFor: (...a) => toolQueries.usageFor(...a),
    get modelWindows() {
      return context.modelWindows
    },
    get context() {
      return context
    },
    get approvalRules() {
      return cards.approvalRules
    },
    get starts() {
      return starts
    },
    get inputs() {
      return inputs
    },
    refuseWhileLettingGo: () => tenure.refuseWhileLettingGo(),
    get cardRests() {
      return cards.cardRests
    },
    joinsRunningTurn: (sessionId) => {
      const tool = meta.get(sessionId)?.tool
      return tool !== undefined && adapters.get(tool)?.capabilities.midTurnInput === true
    },
    contextAtRequest: (sessionId) => {
      const tool = meta.get(sessionId)?.tool
      return tool !== undefined && adapters.get(tool)?.contextAtRequest === true
    },
    get children() {
      return children.children
    },
    userAppFolders: () => {
      const rt = apps.appsHub?.rt
      return rt ? Object.keys(store.adoption.adopted()).map((appId) => rt.userAppDir(appId)) : []
    },
    get lettingGo() {
      return tenure.lettingGo()
    },
    get closing() {
      return tenure.disposing
    },
    createSession: (...a) => starts.createSession(...a),
    cwdFor: (...a) => cwdFor(...a),
    cwdOf: (...a) => modules().projects.registry.cwdOf(...a),
    defaultToolFor: (...a) => toolRegistry.defaultToolFor(...a),
    get remoteAgents() {
      return remote.remoteAgents
    },
    get disposing() {
      return tenure.disposing
    },
    get emit() {
      return emit
    },
    get endpoint() {
      return deps.endpoint
    },
    exportHandoffRecord: (...a) => handoffs.handoffNotes.exportHandoffRecord(...a),
    get events() {
      return events
    },
    get externals() {
      return externals
    },
    firstTool: (...a) => toolRegistry.firstTool(...a),
    mailPoke: (id) => {
      try {
        modules().mail.view.hooks?.sessionChanged(id)
      } catch (e) {
        console.error(`[mail] ${id.slice(0, 8)}: ${errorMessage(e)}`)
      }
    },
    mailStopped: (id, why, error) => modules().mail.view.mailStopped(id, why, error),
    mailTurnEnded: (id) => modules().mail.view.mailTurnEnded(id),
    mailRuns: (id) => modules().mail.view.mailRuns(id),
    mailWork: (id) => {
      try {
        return modules().mail.view.hooks?.openWork?.(id) ?? []
      } catch (e) {
        console.error(`[mail] ${id.slice(0, 8)}: its open work could not be read (${errorMessage(e)})`)
        return null
      }
    },
    mailHandOver: (...a) => modules().mail.view.hooks?.handOver?.(...a) ?? [],
    mailHandOverPreview: (from, to) => {
      try {
        return modules().mail.view.hooks?.handOverPreview?.(from, to) ?? []
      } catch (e) {
        console.error(`[mail] ${from.slice(0, 8)}: what a handoff would move could not be read (${errorMessage(e)})`)
        return null
      }
    },
    mailGone: (id, how) => {
      try {
        modules().mail.view.hooks?.sessionGone(id, how)
      } catch (e) {
        // The trash move has happened and is not undone by the mailbox: the delivery sweep moves the work on at its next run
        console.error(`[mail] ${id.slice(0, 8)}: the work it held could not be moved on (${errorMessage(e)}); the next sweep does it`)
      }
    },
    forgetCommits: (...a) => events.forgetCommits(...a),
    handoffNoteBytes: (...a) => handoffs.noteBytes(...a),
    writeHandoffNote: (...a) => handoffs.writeNote(...a),
    workspace: (...a) => modules().projects.files.workspace(...a),
    handleSink: () => processes.handleSink(),
    get processes() {
      return processes
    },
    get mail() {
      return modules().mail
    },
    get merges() {
      return merges
    },
    get files() {
      return modules().projects.files
    },
    get projectRegistry() {
      return modules().projects.registry
    },
    get projects() {
      return modules().projects
    },
    get selfCompaction() {
      return context.selfCompaction
    },
    stopSelfCompaction: () => context.stop(),
    get handles() {
      return handles
    },
    putHandle: table.putHandle,
    dropHandle: table.dropHandle,
    handoffHeir: (...a) => handoffs.handoffNotes.handoffHeir(...a),
    get handoffChildren() {
      return handoffs.handoffChildren
    },
    get handoffNotes() {
      return handoffs.handoffNotes
    },
    get hostCards() {
      return cards.hostCards
    },
    get interruptions() {
      return interruptions
    },
    get turnContinue() {
      return turnContinue
    },
    get keeperOpts() {
      return keeperOpts
    },
    get launches() {
      return launches
    },
    get leaving() {
      return processes.leaving
    },
    get linkedReader() {
      return deps.linkedReader?.() ?? null
    },
    listCommands: (...a) => toolQueries.listCommands(...a),
    listSessions: (...a) => table.listSessions(...a),
    migrateApprovedMcpServers: (...a) => assistantSlot.proposals.migrateApprovedMcpServers(...a),
    get meta() {
      return meta
    },
    putSession: table.putSession,
    writeSession: table.writeSession,
    dropSession: table.dropSession,
    orderSessions: table.orderSessions,
    refreshLaunchSettings: (...a) => launches.refreshLaunchSettings(...a),
    appSessionMoved: (sessionId, projectId) => apps.appsHub?.sessionMoved(sessionId, projectId),
    appNamesMoved: () => {
      apps.appAccess?.reload()
      apps.appsHub?.reloadNames()
    },
    trashWithProject: (sessionId) => archive.trash.trashWithProject(sessionId),
    forgetProjectApps: (projectId) => apps.appsHub?.rt.forgetProject(projectId),
    get trash() {
      return archive.trash
    },
    modelsWithin: (...a) => toolQueries.modelsWithin(...a),
    listModels: (...a) => toolQueries.listModels(...a),
    moveChildren: (...a) => handoffs.handoffChildren.moveChildren(...a),
    notBeingRemoved: (...a) => notBeingRemoved(...a),
    observeCommit: (...a) => events.observeCommit(...a),
    openSession: (...a) => openSession(...a),
    assistantMemory: (...a) => launchInputs.assistantMemory(...a),
    seat: () => seat,
    sessionReads: (callerId, hubView) => module.sessionReads(callerId, hubView),
    archive: (_callerId, sessionId) => archive.archive(sessionId),
    startAgent: (...a) => children.start(...a),
    onEvent: (e: NormalizedEvent, from?: SessionHandle | null) => events.onEvent(e, from),
    get proposals() {
      return assistantSlot.proposals
    },
    get prLookup() {
      return module.prLookup ?? modules().projects.branchPr
    },
    get prPollMs() {
      return module.prPollMs
    },
    get prCheckedAt() {
      return merges.prCheckedAt
    },
    projectInfo: (...a) => modules().projects.registry.projectInfo(...a),
    projectRow: (...a) => modules().projects.registry.projectRow(...a),
    projectTrusted: (...a) => modules().projects.registry.projectTrusted(...a),
    trustGate: (...a) => modules().projects.registry.trustGate(...a),
    get record() {
      return record
    },
    get recoveryRepair() {
      return recoveryRepair
    },
    rememberBackgroundTasks: (...a) => launches.rememberBackgroundTasks(...a),
    rename: (...a) => sessionSettings.rename(...a),
    requireHandle: (...a) => requireHandle(...a),
    get restartPolicy() {
      return restartPolicy
    },
    restartSession: (...a) => processes.restartSession(...a),
    resumeSession: (...a) => processes.resumeSession(...a),
    get resuming() {
      return processes.resuming
    },
    get running() {
      return processes.running
    },
    sessionsInside: (...a) => sessionsInside(...a),
    sessionOf: (...a) => table.sessionOf(...a),
    setStarred: (...a) => archive.star(...a),
    settingFilesFor: (...a) => launchInputs.settingFilesFor(...a),
    settleState: (...a) => events.settleState(...a),
    linkedChild: (sessionId) => remote.remoteAgents.named(sessionId),
    assistantSkills: () => launchInputs.assistantSkills(),
    stopWatchingReconnect: (...a) => interruptions.stopWatchingReconnect(...a),
    get store() {
      return store
    },
    sweepOrphanHandoffNotes: (...a) => handoffs.handoffNotes.sweepOrphanHandoffNotes(...a),
    notice: (...a) => modules().mail.view.notice(...a),
    tellStart: (callerId, told) => modules().mail.view.notice(callerId, deps.texts.parts.startTexts.told(told)),
    ...deps.texts.parts,
    roleOf: (...a) => tools.roleOf(...a),
    toolLabel: (...a) => toolRegistry.toolLabel(...a),
    get tools() {
      return tools
    },
    nameOf: (id) => {
      const m = meta.get(id)
      return m ? labelOf(store.messages, m) : id
    },
    toolProblem: (...a) => toolRegistry.toolProblem(...a),
    refusal: (...a) => toolRegistry.refusal(...a),
    archiveBusy: (...a) => archive.trash.archiveBusy(...a),
    get trashing() {
      return archive.trash.trashing
    },
    trunkOf: (...a) => modules().projects.registry.trunkOf(...a),
    turnRunning: (...a) => inputs.turnRunning(...a),
    get turnObservers() {
      return inputs.turnObservers
    },
    uiPreferences: (...a) => modules().preferences.store.uiPreferences(...a),
    untilWakeWithdrawn: (...a) => processes.untilWakeWithdrawn(...a),
    machineList: () => deps.machineList?.() ?? [],
    seatTarget: (...a) => assistantSlot.target(...a),
    get handoffs() {
      return handoffs
    },
    get projectCreation() {
      return modules().projects.creation
    },
    get trust() {
      return modules().projects.trust
    },
    get archiveCommands() {
      return archive.trashFlow
    },
    get housekeeping() {
      return archive.housekeepingFlow
    },
    window: () => {
      const rpc = deps.window?.()
      return rpc ? windowCalls(rpc) : null
    },
    updateSettings: (...a) => sessionSettings.updateSettings(...a),
    get updateApplyConsents() {
      return modules().updates.asked.updateApplyConsents
    },
    get versionHint() {
      return deps.versionHint ?? null
    },
    get worktreeRoot() {
      return worktreeRoot
    },
    get worktrees() {
      return worktree.worktrees
    },
    stageWorktreeRecoveryRemoval: (...a) => worktree.stageWorktreeRecoveryRemoval(...a),
    worktreeRecoveryBytes: (...a) => worktree.worktreeRecoveryBytes(...a),
    get layout() {
      return layout
    },
  }

  const tenure = new HostTenure(parts)
  const toolRegistry = new ToolRegistry(parts)
  const launchInputs = new LaunchInputs(parts)
  const layout = new SessionLayout(parts)
  const remote = wireRemote({ host: parts })
  const sessionSettings = new SessionSettings(parts)
  const cards = wireCards({ host: parts })
  const children = wireChildren({ host: parts })
  const handoffs = wireHandoff({ host: parts })
  const sessions = remote.across({ reader: () => deps.linkedReader?.() ?? null, sessionTexts: deps.texts.parts.sessionTexts, noLinks: deps.texts.parts.remoteTexts.noLinks, address: (id) => modules().mail.view.addressOf(id) })
  const tools = deps.tools(parts, { sessions, apps: localApps(parts) })
  const apps = new SessionAppWiring(parts)
  const merges = new MergeChecks(parts)
  const launches = new LaunchRecords(parts)
  const interruptions = new InterruptionWatch(parts)
  // Centralu's own housekeeping, which asks nothing of the person: placed for Centralu, so the line starts closed and its capsule says what happened (#2338)
  const compactNotice = (id: string, text: string, label: string) => events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label, audience: 'centralu', text })
  const context = wireContext({
    settings: store.settings,
    texts: deps.texts.compact,
    setting: () => autoCompactOf(modules().preferences.store.uiPreferences()),
    compaction: {
      sessions: () => table.listSessions(),
      session: (id) => meta.get(id),
      idle: (id) => processes.sessionIdle(id),
      running: (id) => table.isLive(id),
      ready: (id) => modules().mail.view.takesTurn(id),
      command: (id, tool, focus) => {
        const handle = handles.get(id)
        if (handle?.compactCommand) return handle.compactCommand(focus)
        return adapters.get(tool)?.compactCommand?.(focus) ?? '/compact'
      },
      send: (id, text) => events.sendCompact(id, text),
      // An ordinary turn of the session's own, in Centralu's channel with no user row; a session with no process is woken for it
      sendThen: (id, text, line, label) =>
        events.deliverMail(id, { text, quiet: false, line, label, audience: 'centralu' }, { leaving: () => tenure.disposing, atRest: () => modules().mail.view.takesTurn(id) }),
      // What waits to start a turn behind the compact turn: what the tool holds (a tool that cannot say answers null) and mail waiting for the session
      queued: (id) => {
        const held = handles.get(id)?.queuedInputs?.()
        const mail = modules().mail.view.hooks?.waiting?.(id) ?? false
        return mail || (held === undefined ? null : held > 0)
      },
      warnCycles: (id, count) => modules().mail.view.hooks?.compactCycles?.(id, count),
      nudge: (id, text) => handles.get(id)?.nudge?.(text) ?? false,
      notice: compactNotice,
    },
    nudges: {
      session: (id) => meta.get(id),
      // Every session has the sessions tool, whose compact action this nudges toward
      hasCompactTool: (id) => modules().mail.view.canReadMail(id),
    },
  })
  const externals = new ExternalConversations(parts)
  const record = new SessionRecord(parts)
  const toolQueries = new ToolQueries(parts)
  const archive = wireArchive({ host: parts, housekeepingTexts: deps.texts.housekeeping })
  const restartPolicy = new RestartPolicy(parts)
  const worktree = wireWorktree({ host: parts })
  const starts = new SessionStarts(parts)
  const events = new SessionEvents(parts)
  const inputs = new TurnInputs(parts)
  const processes = new SessionProcesses(parts)
  /*
   * Idle sessions go to sleep (#568, sleep.ts): after 15 minutes by default ("Put idle sessions to sleep after", saved as
   * `agents.sleepAfterMinutes`, `off` for never). Every session event is heard: a session that said anything is not quiet
   */
  const SLEEP_AFTER_KEY = 'agents.sleepAfterMinutes'
  const sleeper = new SessionSleeper({
    sessions: table,
    processes,
    canSleep: (tool) => !!adapters.get(tool)?.capabilities.sleep,
    readAfterMinutes: () => parseSleepSetting(store.settings.appSetting(SLEEP_AFTER_KEY)),
    writeAfterMinutes: (minutes) => store.settings.setAppSetting(SLEEP_AFTER_KEY, storedSleepSetting(minutes)),
    overrideMs: deps.sleepOverrideMs ?? null,
  })
  // A turn that found its tool signed out tells every window's tool line at once (tool-sign-ins.ts)
  const signIns = new ToolSignIns(deps.emit, (sessionId) => table.sessionInfo(sessionId)?.tool)
  heard.push((e) => sleeper.observe(e), (e) => signIns.observe(e))
  const turnContinue = new TurnContinue({
    get updates() {
      return modules().updates
    },
    texts: deps.texts.parts.sessionTexts,
    meta,
    writeSession: table.writeSession,
    leaving: () => tenure.disposing,
    compactTurn: (id) => context.selfCompaction.compactTurn(id),
    running: (id) => table.isLive(id),
    settings: () => autoContinueOf(modules().preferences.store.uiPreferences()),
    reachable: async (tool) => {
      const url = await adapters.get(tool)?.apiUrl?.()
      return url ? apiAnswers(url) : true
    },
    note: (e) => events.onEvent(e),
    changed: (m) => {
      store.sessions.upsertSession(m)
      emit({ type: 'interruption', sessionId: m.id, interruption: m.interruption ?? null })
    },
    updateStep: (cut, step, err) => tenure.updateStep(cut, step, err),
    // Through Centralu's channel: sent only while the wait still stands (a Stop or a message of the person's takes it away, even while a restart is waited out)
    send: (id, note, gate) => {
      const skipLine = () => !note.line || (note.cause === 'update' && tenure.leavingForUpdate())
      return events
        .deliverMail(id, { text: note.text, quiet: false, line: note.line, label: note.label, skipLine }, {
          leaving: () => tenure.disposing,
          // The last check before the tool is given the note (deliverMail asks it once, right before): passed, the turn is the tool's
          atRest: () => {
            // A held retry continues a turn that is still running; a stop's continue starts one at rest; an update's gate says both itself
            const stands = gate.live() && (note.cause === 'update' || inTurn(meta.get(id)?.state ?? 'idle') === (note.cause === 'overloaded'))
            if (stands) gate.handed()
            return stands
          },
        })
        // Stopped or taken over while it waited: nothing was sent, and nothing failed
        .catch((err: unknown) => {
          if (!(err instanceof modules().mail.MailNotAtRest)) throw err
        })
    },
  })
  const assistantSlot = wireAssistant({ host: parts })

  /**
   * Where this session actually runs. **The stored path beats the recomputed one** (issue #28).
   *
   * Recomputing this on every start is what orphaned the Assistant. The data directory was
   * renamed, `assistantHome()` dutifully answered with the new path, and Claude Code — which
   * files conversations **by working directory** — went looking somewhere this session's history
   * had never been written. The tool said "not found"; the app called it a deletion. A session's
   * history lives where the session started, so that is the path we read back, not one we
   * re-derive from things that can move underneath it.
   *
   * A worktree session was the first case of this rule: reverting to the project path on resume
   * would silently break isolation while the person still believed it was isolated. Now a worktree's
   * path is also just this same single value, stamped once at creation — not a special case, part of
   * the rule itself.
   *
   * Rows written before v14 have no stored path — the migration deliberately leaves the
   * assistant NULL rather than touching the user's home (see step 14 in store/migrations/v13-v27.ts). Derive
   * theirs once, here, and write it down; from then on the next rename cannot move them either.
   */
  function cwdFor(m: SessionInfo): string {
    const stored = store.sessions.sessionCwd(m.id)
    if (stored) return stored
    const derived = m.worktree?.path ?? modules().projects.registry.cwdOf(m.projectId)
    store.sessions.setSessionCwd(m.id, derived)
    return derived
  }

  /**
   * What the Centralu tools reach of the sessions (#428). Its fields are read when a tool runs, never kept: a kept value would
   * leave the tools on an old one (#757 review, when `reorderSessions` still replaced `meta`; it sorts it in place since #1143).
   */
  const seat: AssistantSeatHost = {
    get store() {
      return store
    },
    get meta() {
      return meta
    },
    get emit() {
      return emit
    },
    projectTrusted: (...a) => parts.projectTrusted(...a),
    get sessionTexts() {
      return deps.texts.parts.sessionTexts
    },
    get projects() {
      return modules().projects
    },
    get projectLookupTexts() {
      return deps.texts.parts.projectLookupTexts
    },
    linkedReader: () => deps.linkedReader?.() ?? null,
  }

  /**
   * Whether `action` raises a card for this session (`PRESET_ASKS`), by the caller's own preset read at the boundary, never
   * its project's or parent's; one still starting has its created one (#2159), one gone is `UNKNOWN_PRESET`
   */
  function presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean {
    const preset = (meta.get(sessionId) ?? apps.starting.get(sessionId))?.permissionPreset ?? UNKNOWN_PRESET
    if (asksAbout(preset, action, risky)) return true
    if (log) console.error(`[permissions] ${preset} session ${sessionId}: ${log} allowed`)
    return false
  }

  /**
   * The other sessions whose folder is inside this worktree (#647): a helper the child started without a worktree of
   * its own works in the child's. One asleep counts too — after a host swap no session has a process, and a message
   * wakes it right there. Removing the worktree under it would lose what it writes next, so cleanup is refused.
   */
  function sessionsInside(target: SessionInfo): SessionInfo[] {
    const root = target.worktree?.path
    if (!root) return []
    const folder = canonicalPath(root)
    return [...meta.values()].filter((s) => {
      if (s.id === target.id) return false
      const cwd = store.sessions.sessionCwd(s.id) ?? s.worktree?.path
      return !!cwd && isInside(folder, canonicalPath(cwd))
    })
  }

  /** Refuses a session whose worktree, or the worktree its folder is in, is being removed (#647) */
  function notBeingRemoved(sessionId: string): void {
    if (worktree.worktrees.worktreeCleanupBlocks(sessionId)) throw rpcError('The session worktree is being removed')
  }

  /** A session that may be woken, sent to or changed now: it exists and no worktree removal holds it (#647) */
  function openSession(sessionId: string): SessionInfo {
    notBeingRemoved(sessionId)
    return table.sessionOf(sessionId)
  }

  function requireHandle(sessionId: string): SessionHandle {
    const h = handles.get(sessionId)
    if (!h) throw sessionNotFound(sessionId)
    return h
  }

  /**
   * Usage over time (docs/agent-host/usage.md "Usage over time"): the figures an earlier run of this host stored come back into the
   * cache ledger, and the recorder starts writing this run's. A store that cannot be read costs the history only.
   */
  function startUsageHistory(): void {
    const { ledger, recorder } = modules().usage
    try {
      store.usage.sweepOrphans()
      const now = Date.now()
      ledger.restore(store.usage.buckets(hourFloor(now - 24 * HOUR_MS), now + HOUR_MS))
    } catch (err) {
      console.error(`[usage] could not restore the cache figures: ${errorMessage(err)}`)
    }
    recorder.start(
      () => [...new Set([...handles.keys()].map((id) => meta.get(id)?.tool).filter((t): t is ToolName => t !== undefined))],
      (tool) => toolQueries.usageFor(tool),
    )
  }

  const module: SessionsModule<T> = {
    table,
    sessions,
    context,
    toolRegistry,
    cards,
    layout,
    sessionSettings,
    children,
    remote,
    handoffs,
    turnContinue,
    launches,
    merges,
    apps,
    tools,
    externals,
    record,
    toolQueries,
    archive,
    worktree,
    starts,
    events,
    inputs,
    processes,
    tenure,
    assistantSlot,
    sleeper,
    signIns,
    hear: (listener) => void heard.push(listener),
    parts,
    sessionReads: (callerId, hubView) => sessionReads(seat, callerId, hubView),
    restore: () => {
      startUsageHistory()
      tenure.restoreAtStart()
      assistantSlot.renameFromOldName()
      /*
       * Sweeps orphaned handoff notes (#106). **Why startup is a safe moment for this**: no handoff is
       * in progress right now — a note being read mid-flight cannot be cleaned up out from under
       * someone. A failure here is no reason to block session restore, so it is not awaited.
       */
      void handoffs.handoffNotes.sweepOrphanHandoffNotes().catch(() => {})
      void archive.trash.sweepSessionFiles()
      // Worktree folders a removal left part way (#2344); listed now, before this host can make one of its own
      module.worktreeSweep = worktree.worktrees.sweepLeftoverWorktrees().catch((e: Error) => console.error(`[worktree] the sweep of leftover worktrees stopped: ${e.message}`))
      // Recovery folders a purge moved aside and never finished with (#647): back for an entry still in the session archive, gone otherwise
      // Not awaited here; a purge waits for it, so it never reads the folder while it is still aside
      recoveryRepair = worktree.repairWorktreeRecoveryRemovals((id) => store.trash.isTrashed(id)).catch((e) => console.error(`[archive] recovery folders left by an interrupted purge were not repaired: ${errorMessage(e)}`))
      /*
       * Merge detection also runs once at startup (#69) — a merge could have happened in a terminal
       * while the app was off. A failure here is no reason to block session restore, so it is not
       * awaited.
       */
      for (const pid of new Set([...meta.values()].filter((s) => s.worktree && s.projectId).map((s) => s.projectId as string))) {
        merges.checkMergedInBackground(pid)
      }
    },
    worktreeSweep: Promise.resolve(),
    prLookup: null,
    prPollMs: 120_000,
  }
  return module
}
