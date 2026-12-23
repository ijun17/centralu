import { sessionReads } from './session-reads.js'
import type { SessionTexts } from './session-texts.js'
import { InterruptionWatch, type InterruptionWatchHost } from './interruption-watch.js'
import { TurnContinue } from './turn-continue.js'
import { LaunchRecords, type LaunchRecordsHost } from './launch-records.js'
import { MergeChecks, type MergeChecksHost } from './merge-checks.js'
import { windowCalls, type WindowMethod, type WindowPort, type WindowRpc } from './window-rpc.js'
import type { Later } from '../kernel/later.js'
import { SessionAppWiring, type SessionAppWiringHost } from './session-app-wiring.js'
import { localApps, type LocalPortsHost } from './local-ports.js'
import { wire as wireRemote, type AcrossHost, type LinkedHostHost, type LinkedSessions, type RemoteAgentsHost, type SessionRemote } from './remote/index.js'
import type { AgentTools, AppsPort, SessionReads, SessionsPort, ToolsHost } from './ports.js'
import { SessionStarts } from './session-start.js'
import type { SessionsModules } from './other-modules.js'
import { SessionEvents } from './session-events.js'
import { TurnInputs } from './turn-inputs.js'
import { SessionProcesses } from './session-processes.js'
import { HostTenure } from './host-tenure.js'
import { wire as wireContext, type CompactTexts, type SessionContext } from './context/index.js'
import { ToolRegistry, type ToolRegistryHost } from './tool-registry.js'
import { LaunchInputs, type LaunchInputsHost } from './launch-inputs.js'
import { SessionLayout, type SessionLayoutHost } from './session-layout.js'
import { wire as wireAssistant, type SessionAssistant } from './assistant/index.js'
import { SessionSettings } from './session-settings.js'
import { parseSleepSetting, SessionSleeper, sleepOverrideFrom, storedSleepSetting } from './sleep.js'
import { setupOf, ToolSignIns } from '../tool-sign-ins.js'
import { worktreesFolder } from '../data-dir.js'
import type { MachineInfo, NormalizedEvent, ToolName } from '@cc/protocol'
import { autoCompactOf, signInStep } from '@cc/protocol'
import { labelOf } from './transcript-view.js'
import { levelsAllowed, type LevelsAllowed } from './levels.js'
import type { AgentAdapter, SessionHandle } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { wire as wireHandoff, type HandoffDeps, type SessionHandoff } from './handoff/index.js'
import { wire as wireChildren, type ChildrenDeps, type SessionChildren } from './children/index.js'
import { EventsOut, SessionTable, type InstalledVersions, type KeeperOpts, type SessionCore } from './session-core.js'
import { SessionAccess } from './session-access.js'
import { RestartPolicy, type RestartHost } from './restart-policy.js'
import { wire as wireWorktree, type SessionWorktree, type WorktreeHost } from './worktree/index.js'
import { wire as wireCards, type HostCardsHost, type SessionCards } from './cards/index.js'
import { ExternalConversations, type ExternalConversationsHost } from './external-conversations.js'
import { SessionRecord, type SessionRecordHost } from './session-record.js'
import { ToolQueries, type ToolQueriesHost } from './tool-queries.js'
import { wire as wireArchive, type ArchiveDeps, type HousekeepingTexts, type SessionArchive } from './archive/index.js'

type SessionsWiring<T extends AgentTools = AgentTools> = {
  texts: { parts: Pick<SessionsParts, 'startTexts' | 'remoteTexts' | 'sessionTexts' | 'projectLookupTexts' | 'localPortsTexts' | 'appCallTexts' | 'attachTexts' | 'runStatusSpec' | 'archiveTexts'>; housekeeping: HousekeepingTexts; compact: CompactTexts }
  tools(host: ToolsHost, ports: { sessions: SessionsPort; apps: AppsPort }): T
}

export type SessionsDeps<T extends AgentTools = AgentTools> = SessionsWiring<T> & {
  store: Store
  adapters: Map<ToolName, AgentAdapter>
  emit: (e: NormalizedEvent) => void
  endpoint?: (sessionId: string) => { url: string; token: string; credential?: string } | null
  keeperOpts?: KeeperOpts
  modules: () => SessionsModules
  late: {
    window: Later<WindowRpc>
    reader: Later<LinkedSessions>
    machineList: Later<() => MachineInfo[]>
    versions: Later<InstalledVersions>
  }
  sleepAfterMs?: string
}

export type SessionsParts = HandoffDeps['host'] & HostCardsHost & Pick<SessionCards, 'hostCards'> & WorktreeHost & RestartHost & ArchiveDeps['host'] & ToolQueriesHost &
  SessionRecordHost & ExternalConversationsHost & SessionCore & ChildrenDeps['host'] & RemoteAgentsHost & InterruptionWatchHost & LaunchRecordsHost & MergeChecksHost & SessionAppWiringHost & LocalPortsHost & AcrossHost & ToolRegistryHost & LaunchInputsHost & SessionLayoutHost & LinkedHostHost

export type SessionsModule<T extends AgentTools = AgentTools> = {
  readonly table: SessionTable
  readonly sessions: SessionsPort
  readonly context: SessionContext
  readonly toolRegistry: ToolRegistry
  readonly cards: SessionCards
  readonly layout: SessionLayout
  readonly sessionSettings: SessionSettings
  readonly children: SessionChildren
  readonly remote: SessionRemote
  readonly handoffs: SessionHandoff
  readonly turnContinue: TurnContinue
  readonly launches: LaunchRecords
  readonly merges: MergeChecks
  readonly apps: SessionAppWiring
  readonly tools: T
  readonly externals: ExternalConversations
  readonly record: SessionRecord
  readonly toolQueries: ToolQueries
  readonly archive: SessionArchive
  readonly worktree: SessionWorktree
  readonly starts: SessionStarts
  readonly events: SessionEvents
  readonly inputs: TurnInputs
  readonly processes: SessionProcesses
  readonly tenure: HostTenure
  readonly assistantSlot: SessionAssistant
  readonly sleeper: SessionSleeper
  readonly signIns: ToolSignIns
  readonly emit: SessionCore['emit']
  readonly levelsAllowed: LevelsAllowed
  readonly sessionTexts: SessionTexts
  readonly window: WindowPort<WindowMethod>
  hear(listener: (e: NormalizedEvent) => void): void
  readonly access: SessionAccess
  readonly interruptions: InterruptionWatch
  readonly launchInputs: LaunchInputs
  readonly restartPolicy: RestartPolicy
  readonly parts: SessionsParts
  sessionReads(callerId: string, hubView?: boolean): SessionReads
}

export function wire<T extends AgentTools>(deps: SessionsDeps<T>): SessionsModule<T> {
  const { store, adapters, modules } = deps
  const keeperOpts = deps.keeperOpts ?? {}
  const out = new EventsOut(deps.emit)
  const { emit } = out
  const worktreeRoot = keeperOpts.worktreeRoot ?? worktreesFolder()
  const table = new SessionTable()
  const { handles, meta } = table
  const window: WindowPort<WindowMethod> = () => {
    const rpc = deps.late.window.peek()
    return rpc ? windowCalls(rpc) : null
  }
  const core = {
    ...table,
    ...deps.texts.parts,
    store,
    adapters,
    emit,
    window,
    worktreeRoot,
    keeperOpts,
    endpoint: deps.endpoint,
    versions: deps.late.versions,
    linkedReader: () => deps.late.reader.peek() ?? null,
  }
  const own = (): SessionsModule<T> => module
  const parts: SessionsParts = {
    ...core,
    interrupt: (id) => inputs.interrupt(id),
    applyStateHint: (...a) => events.applyStateHint(...a),
    get appsHub() {
      return apps.appsHub
    },
    get apps() {
      return apps
    },
    askHost: (...a) => cards.hostCards.askHost(...a),
    presetAsks: (...a) => access.presetAsks(...a),
    backgroundTasksKey: (...a) => launches.backgroundTasksKey(...a),
    get modelWindows() {
      return context.modelWindows
    },
    get context() {
      return context
    },
    get cardRests() {
      return cards.cardRests
    },
    get children() {
      return children.children
    },
    get lettingGo() {
      return tenure.lettingGo()
    },
    createSession: (...a) => starts.createSession(...a),
    cwdFor: (...a) => access.cwdFor(...a),
    defaultToolFor: (...a) => toolRegistry.defaultToolFor(...a),
    get remoteAgents() {
      return remote.remoteAgents
    },
    get disposing() {
      return tenure.disposing
    },
    exportHandoffRecord: (...a) => handoffs.handoffNotes.exportHandoffRecord(...a),
    firstTool: (...a) => toolRegistry.firstTool(...a),
    forgetCommits: (...a) => events.forgetCommits(...a),
    handoffNoteBytes: (...a) => handoffs.noteBytes(...a),
    get processes() {
      return processes
    },
    handoffHeir: (...a) => handoffs.handoffNotes.handoffHeir(...a),
    get hostCards() {
      return cards.hostCards
    },
    get turnContinue() {
      return turnContinue
    },
    migrateApprovedMcpServers: (...a) => assistantSlot.proposals.migrateApprovedMcpServers(...a),
    get trash() {
      return archive.trash
    },
    modelsWithin: (...a) => toolQueries.modelsWithin(...a),
    sameModelFor: (...a) => toolQueries.sameModelFor(...a),
    listModels: (...a) => toolQueries.listModels(...a),
    moveChildren: (...a) => handoffs.handoffChildren.moveChildren(...a),
    observeCommit: (...a) => events.observeCommit(...a),
    sessionReads: (callerId, hubView) => module.sessionReads(callerId, hubView),
    archive: (_callerId, sessionId) => archive.archive(sessionId),
    startAgent: (...a) => children.start(...a),
    choiceError: (...a) => children.choiceError(...a),
    onEvent: (e: NormalizedEvent, from?: SessionHandle | null) => events.onEvent(e, from),
    get proposals() {
      return assistantSlot.proposals
    },
    get prCheckedAt() {
      return merges.prCheckedAt
    },
    get record() {
      return record
    },
    get recoveryRepair() {
      return worktree.repaired
    },
    get assistantSlot() {
      return assistantSlot
    },
    rememberBackgroundTasks: (...a) => launches.rememberBackgroundTasks(...a),
    rename: (...a) => sessionSettings.rename(...a),
    get restartPolicy() {
      return restartPolicy
    },
    restartSession: (...a) => processes.restartSession(...a),
    inputQueued: (id) => processes.inputQueued(id),
    get resuming() {
      return processes.resuming
    },
    get running() {
      return processes.running
    },
    sessionsInside: (...a) => access.sessionsInside(...a),
    setStarred: (...a) => archive.star(...a),
    settingFilesFor: (...a) => launchInputs.settingFilesFor(...a),
    settleState: (...a) => events.settleState(...a),
    stopWatchingReconnect: (...a) => interruptions.stopWatchingReconnect(...a),
    sweepOrphanHandoffNotes: (...a) => handoffs.handoffNotes.sweepOrphanHandoffNotes(...a),
    roleOf: (...a) => tools.roleOf(...a),
    get tools() {
      return tools
    },
    nameOf: (id) => {
      const m = meta.get(id)
      return m ? labelOf(store.messages, m) : id
    },
    toolProblem: (...a) => toolRegistry.toolProblem(...a),
    detect: (...a) => toolRegistry.detect(...a),
    heirTool: (...a) => toolRegistry.heirTool(...a),
    refusal: (...a) => toolRegistry.refusal(...a),
    archiveBusy: (...a) => archive.trash.archiveBusy(...a),
    get trashing() {
      return archive.trash.trashing
    },
    turnRunning: (...a) => inputs.turnRunning(...a),
    get turnObservers() {
      return inputs.turnObservers
    },
    untilWakeWithdrawn: (...a) => processes.untilWakeWithdrawn(...a),
    seatTarget: (...a) => assistantSlot.target(...a),
    updateSettings: (...a) => sessionSettings.updateSettings(...a),
    versionHint: (tool) => toolRegistry.versionHint(tool),
    get worktrees() {
      return worktree.worktrees
    },
    stageWorktreeRecoveryRemoval: (...a) => worktree.stageWorktreeRecoveryRemoval(...a),
    worktreeRecoveryBytes: (...a) => worktree.worktreeRecoveryBytes(...a),
    get layout() {
      return layout
    },
  }

  const tenure = new HostTenure(core, own, modules)
  const toolRegistry = new ToolRegistry(core, modules)
  const launchInputs = new LaunchInputs(parts, modules)
  const layout = new SessionLayout(parts)
  const remote = wireRemote({ host: parts, modules })
  const sessionSettings = new SessionSettings(core, own, modules)
  const cards = wireCards({ host: parts })
  const children = wireChildren({ host: parts, modules })
  const handoffs = wireHandoff({ host: parts, modules })
  const sessions = remote.across({ reader: () => deps.late.reader.peek() ?? null, sessionTexts: deps.texts.parts.sessionTexts, noLinks: deps.texts.parts.remoteTexts.noLinks, address: (id) => modules().mail.view.addressOf(id), ownIds: () => modules().mail.view.ownIds(), hubs: () => modules().mail.view.hubs() })
  const toolsHost: ToolsHost = {
    meta,
    rowOf: table.rowOf,
    levelsAllowed,
    hostCards: cards.hostCards,
    machineList: () => deps.late.machineList.peek()?.() ?? [],
    handoffs,
    get proposals() {
      return assistantSlot.proposals
    },
    get archiveCommands() {
      return archive.trashFlow
    },
    get housekeeping() {
      return archive.housekeepingFlow
    },
  }
  const tools = deps.tools(toolsHost, { sessions, apps: localApps(parts, modules) })
  const apps = new SessionAppWiring(parts, modules)
  const access = new SessionAccess({
    store,
    meta,
    cwdOf: (projectId) => modules().projects.registry.cwdOf(projectId),
    cleanupBlocks: (sessionId) => worktree.worktrees.worktreeCleanupBlocks(sessionId),
    sessionOf: (sessionId) => table.sessionOf(sessionId),
    rowOf: table.rowOf,
  })
  const merges = new MergeChecks(parts, modules)
  const launches = new LaunchRecords(parts, modules)
  const interruptions = new InterruptionWatch(parts)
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
      handle: (id) => handles.get(id),
      adapter: (tool) => adapters.get(tool),
      send: (id, text) => events.sendCompact(id, text),
      sendThen: (id, text, line, label, stands) =>
        events.deliverMail(id, { text, quiet: false, line, label, audience: 'centralu' }, { leaving: () => tenure.disposing, atRest: () => stands() && modules().mail.view.takesTurn(id) }),
      restarting: (id) => restartPolicy.deferredRestarts.get(id),
      dropped: (id) => restartPolicy.applyDeferredRestart(id),
      mailWaiting: (id) => modules().mail.view.hooks.peek()?.waiting?.(id) ?? false,
      warnCycles: (id, count) => modules().mail.view.hooks.peek()?.compactCycles?.(id, count),
      note: (e) => events.onEvent(e),
    },
    nudges: {
      session: (id) => meta.get(id),
      hasCompactTool: (id) => modules().mail.view.canReadMail(id),
    },
  })
  const externals = new ExternalConversations(parts, modules)
  const record = new SessionRecord(parts, modules)
  const signIns = new ToolSignIns(
    deps.emit,
    (sessionId) => table.sessionInfo(sessionId)?.tool,
    async (tool) => {
      const adapter = adapters.get(tool)
      if (!adapter) return null
      const found = await toolRegistry.detect(adapter)
      return { label: adapter.descriptor.label, setup: setupOf(found), ...(found.signInStamp === undefined ? {} : { signInStamp: found.signInStamp }) }
    },
    (tool, by, since) => {
      const adapter = adapters.get(tool)
      if (!adapter) return
      const step = signInStep(adapter.descriptor, adapter.setup ? 'centralu' : 'terminal')
      modules().mail.view.hooks.peek()?.signInLost?.(tool, { label: adapter.descriptor.label, step, by }, since)
    },
  )
  const toolQueries = new ToolQueries(parts, modules, signIns)
  const archive = wireArchive({ host: parts, modules, housekeepingTexts: deps.texts.housekeeping })
  const restartPolicy = new RestartPolicy(parts)
  const worktree = wireWorktree({ host: parts, modules })
  const starts = new SessionStarts(core, own, modules)
  const events = new SessionEvents(core, own, modules)
  const inputs = new TurnInputs(core, own)
  const processes = new SessionProcesses(core, own, modules)
  const SLEEP_AFTER_KEY = 'agents.sleepAfterMinutes'
  const sleeper = new SessionSleeper({
    sessions: table,
    processes,
    canSleep: (tool) => !!adapters.get(tool)?.capabilities.sleep,
    readAfterMinutes: () => parseSleepSetting(store.settings.appSetting(SLEEP_AFTER_KEY)),
    writeAfterMinutes: (minutes) => store.settings.setAppSetting(SLEEP_AFTER_KEY, storedSleepSetting(minutes)),
    overrideMs: sleepOverrideFrom(deps.sleepAfterMs),
  })
  out.hear((e) => sleeper.observe(e))
  out.hear((e) => signIns.observe(e))
  const turnContinue = new TurnContinue(core, own, modules)
  const assistantSlot = wireAssistant({ host: core, own, modules })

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
    emit,
    levelsAllowed,
    sessionTexts: deps.texts.parts.sessionTexts,
    window,
    hear: (listener) => out.hear(listener),
    access,
    interruptions,
    launchInputs,
    restartPolicy,
    parts,
    sessionReads: (callerId, hubView) => sessionReads(core, modules, callerId, hubView),
  }
  return module
}
