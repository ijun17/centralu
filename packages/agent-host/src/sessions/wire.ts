import { sessionReads } from './session-reads.js'
import type { SessionTexts } from './session-texts.js'
import type { RemoteStartTexts, StartTexts } from './start-facts.js'
import type { ProjectLookupTexts } from '../projects/port.js'
import { InterruptionWatch } from './interruption-watch.js'
import { TurnContinue } from './turn-continue.js'
import { LaunchRecords } from './launch-records.js'
import { MergeChecks } from './merge-checks.js'
import { windowCalls, type WindowMethod, type WindowPort, type WindowRpc } from './window-rpc.js'
import type { Later } from '../kernel/later.js'
import { SessionAppWiring, type SessionAppWiringHost } from './session-app-wiring.js'
import { localApps, type LocalPortsTexts } from './local-ports.js'
import { wire as wireRemote, type LinkedSessions, type SessionRemote } from './remote/index.js'
import type { AgentTools, MiniappHookPort, AppsPort, HookPort, SessionReads, SessionsPort, ToolsHost, ToolsOwn } from './ports.js'
import { SessionStarts } from './session-start.js'
import type { SessionsModules } from './other-modules.js'
import { SessionEvents } from './session-events.js'
import { TurnInputs } from './turn-inputs.js'
import { SessionProcesses } from './session-processes.js'
import { HostTenure } from './host-tenure.js'
import { wire as wireContext, type CompactTexts, type SessionContext } from './context/index.js'
import { ToolRegistry } from './tool-registry.js'
import { LaunchInputs } from './launch-inputs.js'
import { SessionLayout } from './session-layout.js'
import { wire as wireAssistant, type SessionAssistant } from './assistant/index.js'
import { SessionSettings } from './session-settings.js'
import { parseSleepSetting, SessionSleeper, sleepOverrideFrom, storedSleepSetting } from './sleep.js'
import { setupOf, ToolSignIns } from '../tool-sign-ins.js'
import { worktreesFolder } from '../data-dir.js'
import type { MachineInfo, NormalizedEvent, ToolName } from '@cc/protocol'
import { signInStep } from '@cc/protocol'
import { levelsAllowed, type LevelsAllowed } from './levels.js'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { wire as wireHandoff, type SessionHandoff } from './handoff/index.js'
import { wire as wireChildren, type SessionChildren } from './children/index.js'
import { EventsOut, SessionTable, type InstalledVersions, type KeeperOpts, type SessionCore } from './session-core.js'
import { SessionAccess } from './session-access.js'
import { RestartPolicy } from './restart-policy.js'
import { wire as wireWorktree, type SessionWorktree } from './worktree/index.js'
import { wire as wireCards, type SessionCards } from './cards/index.js'
import { ExternalConversations } from './external-conversations.js'
import { SessionRecord } from './session-record.js'
import { ToolQueries } from './tool-queries.js'
import { wire as wireArchive, type ArchiveTexts, type HousekeepingTexts, type SessionArchive } from './archive/index.js'

type CoreTexts = Pick<SessionAppWiringHost, 'appCallTexts' | 'attachTexts' | 'runStatusSpec'> & {
  readonly sessionTexts: SessionTexts
  readonly startTexts: StartTexts
  readonly remoteTexts: RemoteStartTexts
  readonly projectLookupTexts: ProjectLookupTexts
  readonly localPortsTexts: LocalPortsTexts
  readonly archiveTexts: ArchiveTexts
}

type SessionsWiring<T extends AgentTools = AgentTools> = {
  texts: { core: CoreTexts; housekeeping: HousekeepingTexts; compact: CompactTexts }
  tools(host: ToolsHost, own: () => ToolsOwn, ports: { sessions: SessionsPort; apps: AppsPort }): T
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
    hooks: Later<MiniappHookPort>
  }
  sleepAfterMs?: string
}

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
  readonly hear: EventsOut['hear']
  readonly access: SessionAccess
  readonly interruptions: InterruptionWatch
  readonly launchInputs: LaunchInputs
  readonly restartPolicy: RestartPolicy
  sessionReads(callerId: string, hubView?: boolean): SessionReads
}

export function wire<T extends AgentTools>(deps: SessionsDeps<T>): SessionsModule<T> {
  const { store, adapters, modules } = deps
  const keeperOpts = deps.keeperOpts ?? {}
  const out = new EventsOut(deps.emit)
  const { emit } = out
  const worktreeRoot = keeperOpts.worktreeRoot ?? worktreesFolder()
  const table = new SessionTable()
  const window: WindowPort<WindowMethod> = () => {
    const rpc = deps.late.window.peek()
    return rpc ? windowCalls(rpc) : null
  }
  const core = {
    ...table,
    ...deps.texts.core,
    store,
    adapters,
    emit,
    window,
    worktreeRoot,
    keeperOpts,
    endpoint: deps.endpoint,
    versions: deps.late.versions,
    hook: ((point, session, given) => deps.late.hooks.peek()?.fire(point, session, given) ?? null) satisfies HookPort,
    askHookAgain: (async (late) => (await deps.late.hooks.peek()?.askAgain(late)) ?? null) satisfies MiniappHookPort['askAgain'],
    hookOn: ((point, miniapp, project) => deps.late.hooks.peek()?.isOn(point, miniapp, project) ?? false) satisfies MiniappHookPort['isOn'],
    linkedReader: () => deps.late.reader.peek() ?? null,
    machineList: () => deps.late.machineList.peek()?.() ?? [],
  }
  const own = (): SessionsModule<T> => module
  const tenure = new HostTenure(core, own, modules)
  const toolRegistry = new ToolRegistry(core, modules)
  const launchInputs = new LaunchInputs(core, own, modules)
  const layout = new SessionLayout(core)
  const remote = wireRemote({ host: core, own, modules })
  const sessionSettings = new SessionSettings(core, own, modules)
  const cards = wireCards({ host: core, own })
  const children = wireChildren({ host: core, own, modules })
  const handoffs = wireHandoff({ host: core, own, modules })
  const sessions = remote.across()
  const tools = deps.tools(core, own, { sessions, apps: localApps(core, own, modules) })
  const apps = new SessionAppWiring(core, own, modules)
  const access = new SessionAccess(core, own, modules)
  const merges = new MergeChecks(core, own, modules)
  const launches = new LaunchRecords(core, own, modules)
  const interruptions = new InterruptionWatch(core, own)
  const context = wireContext({ host: core, own, modules, texts: deps.texts.compact, hook: core.hook })
  const externals = new ExternalConversations(core, own, modules)
  const record = new SessionRecord(core, own, modules)
  const signIns = new ToolSignIns(
    emit,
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
      const step = signInStep(adapter.descriptor, adapter.setup?.current().signIn === 'centralu' ? 'centralu' : 'terminal')
      modules().mail.view.hooks.peek()?.signInLost?.(tool, { label: adapter.descriptor.label, step, by }, since)
    },
  )
  const toolQueries = new ToolQueries(core, own, modules, signIns)
  const archive = wireArchive({ host: core, own, modules, housekeepingTexts: deps.texts.housekeeping })
  const restartPolicy = new RestartPolicy(core, own)
  const worktree = wireWorktree({ host: core, own, modules })
  const starts = new SessionStarts(core, own, modules)
  const events = new SessionEvents(core, own, modules)
  const inputs = new TurnInputs(core, own, modules)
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
  out.hear(sleeper.observe)
  out.hear(signIns.observe)
  const turnContinue = new TurnContinue(core, own, modules)
  out.hear(turnContinue.heard)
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
    sessionTexts: core.sessionTexts,
    window,
    hear: out.hear,
    access,
    interruptions,
    launchInputs,
    restartPolicy,
    sessionReads: (callerId, hubView) => sessionReads(core, modules, callerId, hubView),
  }
  return module
}
