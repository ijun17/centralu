import { defaultCapabilities } from '../capabilities.js'
import { changedFileCount, gridWithSuccessor, type NormalizedEvent, type RpcParams } from '@cc/protocol/client'
import type { DesktopFilesPort, EventsPort, HostCalls, Platform } from '../ports/index.js'
import { AgentVersionsMock } from './agent-versions.js'
import { AppReachMock } from './app-reach.js'
import { AppVersionsMock } from './app-versions.js'
import { AppRegistry } from './app-registry.js'
import { AppSettingsMock } from './app-settings.js'
import { ApprovalsMock } from './approvals.js'
import { AppsMock } from './apps.js'
import { BackgroundTasksMock } from './background-tasks.js'
import { MockClock } from './clock.js'
import { CommandsMock } from './commands.js'
import { EventBus, type Emit } from './event-bus.js'
import { ExternalSessionsMock } from './external-sessions.js'
import { FilesMock, ReportsMock } from './files.js'
import { GitMock } from './git.js'
import { GridMock } from './grid.js'
import { HostRequestsMock } from './host-requests.js'
import { HandoffMock } from './handoff.js'
import { KeeperMock } from './keeper.js'
import { MachinesMock } from './machines.js'
import { MailMock } from './mail.js'
export { mockSessionParty } from './mail.js'
import { AssistantMock } from './assistant.js'
import { OwnAgentsMock } from './own-agents.js'
import { PreferencesMock } from './preferences.js'
import { ProjectStore } from './project-store.js'
import { ProjectsMock } from './projects.js'
import { ProposalsMock } from './proposals.js'
import { MessageSearchMock } from './message-search.js'
import { SessionStore } from './session-store.js'
import { SessionsMock } from './sessions.js'
import { SystemMock } from './system.js'
import { TerminalsMock } from './terminals.js'
import { ThemesMock } from './themes.js'
import { ToolsMock } from './tools.js'
import { TrashMock } from './trash.js'
import { UpdatesMock } from './updates.js'
import { UsageMock } from './usage.js'
import { type MemoryFsState } from './memory-fs.js'

export type MockOptions = {
  now?: () => number
}

export class MockPlatform implements Platform {
  private readonly clock = new MockClock(() => Date.now())
  private readonly bus = new EventBus()
  private readonly forward: Emit = (event) => this.emit(event)
  private readonly store = new SessionStore(this.clock)
  private readonly toolsMock = new ToolsMock(this.forward)
  private readonly backgroundMock = new BackgroundTasksMock(this.forward)
  private readonly gitMock = new GitMock((...asked) => this.projectStore.requireTrusted(...asked))
  private readonly projectStore = new ProjectStore(() => changedFileCount(this.gitMock.gitState.files), this.toolsMock.detected[0]?.name ?? null)
  private readonly externalSessionsMock = new ExternalSessionsMock(this.store)
  private readonly gridMock = new GridMock(this.store, this.projectStore, this.forward)
  private readonly trashMock = new TrashMock(this.clock, this.forward, this.store, this.projectStore, this.gridMock)
  private readonly mailMock = new MailMock(this.clock, this.forward, (id) => this.store.sessions.get(id)?.name ?? null)
  private readonly sessionsMock = new SessionsMock(this.clock, this.forward, this.store, this.projectStore, this.externalSessionsMock, this.trashMock, this.mailMock)
  private readonly agentVersionsMock = new AgentVersionsMock(this.clock, this.forward, this.store, this.toolsMock, this.backgroundMock, this.sessionsMock)
  private readonly registry = new AppRegistry(this.forward)
  private readonly assistantMock = new AssistantMock(this.clock, this.store, this.projectStore)
  private readonly appReachMock = new AppReachMock(this.store, this.registry)
  private readonly appVersionsMock = new AppVersionsMock(this.clock, this.forward, this.registry)
  private readonly appSettingsMock = new AppSettingsMock(this.forward, this.registry)
  private readonly messageSearch = new MessageSearchMock()
  private readonly approvalsMock = new ApprovalsMock(this.clock, this.forward, this.store)
  private readonly appsMock = new AppsMock(this.clock, this.forward, this.store, this.registry)
  private readonly terminalsMock = new TerminalsMock(this.clock, this.projectStore)
  private readonly commandsMock = new CommandsMock(this.clock, this.terminalsMock)
  private readonly filesMock = new FilesMock()
  private readonly handoffMock = new HandoffMock(this.store, this.projectStore, () => this, this.forward, (from, to) => {
    const grid = gridWithSuccessor(this.gridMock.gridPanels, from, to)
    if (grid) this.gridMock.gridPanels = grid
  }, (settings) => this.assistantMock.make(settings))
  private readonly updatesMock = new UpdatesMock(this.clock, this.forward)
  private readonly hostRequestsMock = new HostRequestsMock(this.clock, this.forward)
  private readonly keeperMock = new KeeperMock(this.updatesMock)
  private readonly machinesMock = new MachinesMock(this.forward, this.projectStore)
  readonly programsMock = this.machinesMock.programsMock
  readonly ownAgentsMock = new OwnAgentsMock(this.forward, this.toolsMock)
  private readonly preferencesMock = new PreferencesMock(this.forward)
  private readonly projectsMock = new ProjectsMock(this.clock, this.forward, this.store, this.projectStore, this.registry, this.gridMock, this.machinesMock, this.trashMock)
  private readonly proposalsMock = new ProposalsMock(this.forward)
  private readonly systemMock = new SystemMock()
  private readonly themesMock = new ThemesMock(this.forward)
  readonly mockReports = new ReportsMock(this.forward)
  private readonly usageMock = new UsageMock()

  readonly agents: HostCalls['agents'] = {
    ...this.sessionsMock.agents,
    ...this.approvalsMock.agents,
    ...this.toolsMock.agents,
    ...this.backgroundMock.agents,
    ...this.handoffMock.agents,
    ...this.proposalsMock.agents,
    ...this.externalSessionsMock.agents,
    ...this.usageMock.agents,
    ...this.agentVersionsMock.agents,
  }
  readonly sessions = this.sessionsMock.sessions
  readonly messages: HostCalls['messages'] = { ...this.sessionsMock.messages, ...this.messageSearch.messages }
  readonly attachments = this.sessionsMock.attachments
  readonly assistant: HostCalls['assistant'] = { ...this.assistantMock.assistant, ...this.handoffMock.assistant }
  readonly grid = this.gridMock.grid
  readonly usage = this.usageMock.usage
  readonly miniapps: HostCalls['miniapps'] = {
    ...this.appsMock.miniapps,
    ...this.appReachMock.miniapps,
    ...this.appSettingsMock.miniapps,
    ...this.appVersionsMock.miniapps,
  }
  readonly appViews = this.appsMock.appViews
  readonly projects: HostCalls['projects'] = {
    ...this.projectsMock.projects,
    setCommands: async ({ projectId, commands }) => {
      await this.commandsMock.stopDropped(projectId, new Set(commands.map((c) => c.command.trim())))
      return this.projectsMock.projects.setCommands({ projectId, commands })
    },
  }
  readonly worktrees = this.projectsMock.worktrees
  readonly machines = this.machinesMock.machines
  readonly programs = this.programsMock.programs
  readonly ownAgents = this.ownAgentsMock.ownAgents
  readonly mail = this.mailMock.mail
  readonly mockMail = this.mailMock
  readonly mockSchedules = this.mailMock.scheduled
  readonly schedules = this.mockSchedules.schedules
  readonly secrets = this.sessionsMock.secrets
  readonly mockSecrets = this.sessionsMock
  readonly trash = this.trashMock.trash
  readonly subagents = this.trashMock.subagents
  readonly fs = this.filesMock.fs
  readonly files = this.filesMock.files
  readonly desktopFiles: DesktopFilesPort = { ...this.filesMock.desktopFiles, ...this.mockReports.desktopFiles, ...this.themesMock.desktopFiles }
  readonly git = this.gitMock.git
  readonly terminal = this.terminalsMock.terminal
  readonly commands = this.commandsMock.commands
  readonly events: EventsPort = { ...this.bus.events, ...this.terminalsMock.events, listeners: () => ({}) }
  readonly system = this.systemMock.system
  readonly workspace = this.preferencesMock.workspace
  readonly prefs = this.preferencesMock.prefs
  readonly themes = this.themesMock.themes
  readonly reports = this.mockReports.reports
  readonly updates = this.updatesMock.updates
  readonly requests = this.hostRequestsMock.requests
  readonly crashReports: RpcParams<'ui.reportCrash'>[] = []
  readonly memoryReports: Record<string, number>[] = []
  memoryProbeOn = false
  readonly ui: HostCalls['ui'] = {
    reportCrash: async (crash) => {
      this.crashReports.push(crash)
      return {}
    },
    reportMemory: async ({ counts } = {}) => {
      if (counts && this.memoryProbeOn) this.memoryReports.push(counts)
      return { on: this.memoryProbeOn }
    },
  }
  devServer: string | null = null
  readonly host: HostCalls['host'] = { devServer: async () => ({ url: this.devServer }) }
  readonly relaunch = this.keeperMock.relaunch
  readonly background = this.keeperMock.background
  readonly processes = this.keeperMock.processes

  constructor(opts: MockOptions = {}) {
    if (opts.now) this.clock.now = opts.now
  }

  readonly capabilities = defaultCapabilities({ fileManagerName: 'Finder' })

  emit(event: NormalizedEvent, id?: string): void {
    if (event.type === 'subagent_event') {
      const stepSeq = this.store.recordSubagentStep(event)
      if (stepSeq !== null) this.bus.broadcast({ ...event, stepSeq })
      return
    }
    this.backgroundMock.track(event)
    if (this.store.isRepeatedNotice(event)) return
    let out: NormalizedEvent = event
    this.registry.recordInlineView(event)
    if (event.sessionId) {
      const s = this.store.sessions.get(event.sessionId)
      if (s) {
        this.store.applyLiveFacts(s, event)
        out = this.store.record(s, event, out)
      }
    }
    this.bus.broadcast(out, id)
  }

  get fsState(): MemoryFsState {
    return this.filesMock.memoryFs.state
  }
  set fsState(state: MemoryFsState) {
    this.filesMock.memoryFs.state = state
  }

  get heldSessions() { return this.store.sessions }
  set heldSessions(value: SessionStore['sessions']) { this.store.sessions = value }
  get heldMessages() { return this.store.messages }
  set heldMessages(value: SessionStore['messages']) { this.store.messages = value }
  get subagentMessages() { return this.store.subagentMessages }
  set subagentMessages(value: SessionStore['subagentMessages']) { this.store.subagentMessages = value }
  get subagentReads() { return this.store.subagentReads }
  set subagentReads(value: SessionStore['subagentReads']) { this.store.subagentReads = value }

  get externalAppList() { return this.registry.externalAppList }
  set externalAppList(value: AppRegistry['externalAppList']) { this.registry.externalAppList = value }
  get appErrors() { return this.registry.appErrors }
  get appRuns() { return this.registry.appRuns }
  get pinnedInstances() { return this.registry.pinnedInstances }
  get inlineInstances() { return this.registry.inlineInstances }
  get inlineRecords() { return this.registry.inlineRecords }

  get lastPicked() { return this.projectStore.lastPicked }
  set lastPicked(value: ProjectStore['lastPicked']) { this.projectStore.lastPicked = value }
  get projectsList() { return this.projectStore.list }
  set projectsList(value: ProjectStore['list']) { this.projectStore.list = value }

  get cannotOpen() { return this.sessionsMock.cannotOpen }
  get unresumable() { return this.sessionsMock.unresumable }
  get savedAttachments() { return this.sessionsMock.savedAttachments }
  get sentAttachments() { return this.sessionsMock.sentAttachments }
  get attachmentData() { return this.sessionsMock.attachmentData }
  get restarted() { return this.sessionsMock.restarted }
  set restarted(value: SessionsMock['restarted']) { this.sessionsMock.restarted = value }
  get lastCreateParams() { return this.sessionsMock.lastCreateParams }
  set lastCreateParams(value: SessionsMock['lastCreateParams']) { this.sessionsMock.lastCreateParams = value }
  get createParamsLog() { return this.sessionsMock.createParamsLog }
  get mockWorktreeDirty() { return this.sessionsMock.mockWorktreeDirty }
  set mockWorktreeDirty(value: SessionsMock['mockWorktreeDirty']) { this.sessionsMock.mockWorktreeDirty = value }
  get messageImages() { return this.sessionsMock.messageImages }
  get messageImageCalls() { return this.sessionsMock.messageImageCalls }
  get resumeCalls() { return this.sessionsMock.resumeCalls }
  set resumeCalls(value: SessionsMock['resumeCalls']) { this.sessionsMock.resumeCalls = value }
  get wakeDelayMs() { return this.sessionsMock.wakeDelayMs }
  set wakeDelayMs(value: SessionsMock['wakeDelayMs']) { this.sessionsMock.wakeDelayMs = value }

  get approvalAnswers() { return this.approvalsMock.approvalAnswers }

  get assistantTool() { return this.assistantMock.assistantTool }
  set assistantTool(value: AssistantMock['assistantTool']) { this.assistantMock.assistantTool = value }

  get mcpProposalList() { return this.proposalsMock.mcpProposalList }
  get mcpApproved() { return this.proposalsMock.mcpApproved }
  get skillProposalList() { return this.proposalsMock.skillProposalList }
  get proposalReads() { return this.proposalsMock.proposalReads }
  set proposalReads(value: ProposalsMock['proposalReads']) { this.proposalsMock.proposalReads = value }
  get skillList() { return this.proposalsMock.skillList }

  get handoffNotes() { return this.handoffMock.handoffNotes }
  set handoffNotes(value: HandoffMock['handoffNotes']) { this.handoffMock.handoffNotes = value }

  get externalSessions() { return this.externalSessionsMock.externalSessions }
  set externalSessions(value: ExternalSessionsMock['externalSessions']) { this.externalSessionsMock.externalSessions = value }
  get externalHistory() { return this.externalSessionsMock.externalHistory }
  set externalHistory(value: ExternalSessionsMock['externalHistory']) { this.externalSessionsMock.externalHistory = value }
  get holdExternalSessions() { return this.externalSessionsMock.holdExternalSessions }
  set holdExternalSessions(value: boolean) { this.externalSessionsMock.holdExternalSessions = value }
  releaseExternalSessions(): void { this.externalSessionsMock.releaseExternalSessions() }

  get externallyDeleted() { return this.trashMock.externallyDeleted }
  get trashBin() { return this.trashMock.trashBin }
  get keptRuns() { return this.trashMock.keptRuns }
  keepRun(...a: Parameters<TrashMock['keepRun']>): void { this.trashMock.keepRun(...a) }

  get setupCalls() { return this.toolsMock.setupCalls }
  get detected() { return this.toolsMock.detected }
  set detected(value: ToolsMock['detected']) { this.toolsMock.detected = value }
  get machineDetected() { return this.toolsMock.machineDetected }
  set machineDetected(value: ToolsMock['machineDetected']) { this.toolsMock.machineDetected = value }
  get commandState() { return this.toolsMock.commandState }
  set commandState(value: ToolsMock['commandState']) { this.toolsMock.commandState = value }
  get commandsError() { return this.toolsMock.commandsError }
  set commandsError(value: ToolsMock['commandsError']) { this.toolsMock.commandsError = value }

  get usageState() { return this.usageMock.usageState }
  set usageState(value: UsageMock['usageState']) { this.usageMock.usageState = value }
  get toolUsage() { return this.usageMock.toolUsage }
  set toolUsage(value: UsageMock['toolUsage']) { this.usageMock.toolUsage = value }
  get settledUsage() { return this.usageMock.settledUsage }
  set settledUsage(value: UsageMock['settledUsage']) { this.usageMock.settledUsage = value }
  get settleDelayMs() { return this.usageMock.settleDelayMs }
  set settleDelayMs(value: number) { this.usageMock.settleDelayMs = value }
  get machineUsage() { return this.usageMock.machineUsage }
  set machineUsage(value: UsageMock['machineUsage']) { this.usageMock.machineUsage = value }
  get usageCalls() { return this.usageMock.usageCalls }
  set usageCalls(value: UsageMock['usageCalls']) { this.usageMock.usageCalls = value }
  get usageHistoryState() { return this.usageMock.usageHistoryState }
  set usageHistoryState(value: UsageMock['usageHistoryState']) { this.usageMock.usageHistoryState = value }
  get usageHistoryError() { return this.usageMock.usageHistoryError }
  set usageHistoryError(value: UsageMock['usageHistoryError']) { this.usageMock.usageHistoryError = value }
  get usageHistoryCalls() { return this.usageMock.usageHistoryCalls }
  set usageHistoryCalls(value: UsageMock['usageHistoryCalls']) { this.usageMock.usageHistoryCalls = value }
  get cacheStats() { return this.usageMock.cacheStats }
  set cacheStats(value: UsageMock['cacheStats']) { this.usageMock.cacheStats = value }

  get agentVersions() { return this.agentVersionsMock.agentVersions }
  set agentVersions(value: AgentVersionsMock['agentVersions']) { this.agentVersionsMock.agentVersions = value }
  get sleepPolicy() { return this.agentVersionsMock.sleepPolicy }
  set sleepPolicy(value: AgentVersionsMock['sleepPolicy']) { this.agentVersionsMock.sleepPolicy = value }

  get stoppedTasks() { return this.backgroundMock.stoppedTasks }
  get interrupts() { return this.backgroundMock.interrupts }

  get heldViews() { return this.appsMock.heldViews }
  get restarts() { return this.appsMock.restarts }
  get appRunReads() { return this.appsMock.appRunReads }
  set appRunReads(value: AppsMock['appRunReads']) { this.appsMock.appRunReads = value }
  get appRunsProvider() { return this.appsMock.appRunsProvider }
  set appRunsProvider(value: AppsMock['appRunsProvider']) { this.appsMock.appRunsProvider = value }
  get openedViews() { return this.appsMock.openedViews }
  get closedViews() { return this.appsMock.closedViews }
  get viewMessages() { return this.appsMock.viewMessages }
  get reopenedViews() { return this.appsMock.reopenedViews }
  get inlineInstanceProvider() { return this.appsMock.inlineInstanceProvider }
  set inlineInstanceProvider(value: AppsMock['inlineInstanceProvider']) { this.appsMock.inlineInstanceProvider = value }
  get openViewProvider() { return this.appsMock.openViewProvider }
  set openViewProvider(value: AppsMock['openViewProvider']) { this.appsMock.openViewProvider = value }
  get viewFrameProvider() { return this.appsMock.viewFrameProvider }
  set viewFrameProvider(value: AppsMock['viewFrameProvider']) { this.appsMock.viewFrameProvider = value }
  get appToolCalls() { return this.appsMock.appToolCalls }
  get appToolHandler() { return this.appsMock.appToolHandler }
  set appToolHandler(value: AppsMock['appToolHandler']) { this.appsMock.appToolHandler = value }
  get appTools() { return this.appsMock.appTools }
  get appToolReads() { return this.appsMock.appToolReads }
  get appResources() { return this.appsMock.appResources }
  get appResourceReads() { return this.appsMock.appResourceReads }

  get appAttachments() { return this.appReachMock.appAttachments }
  get reachAsks() { return this.appReachMock.reachAsks }

  get secretWrites() { return this.appSettingsMock.secretWrites }
  get appUsage() { return this.appSettingsMock.appUsage }

  get appVersions() { return this.appVersionsMock.appVersions }
  get restoredVersions() { return this.appVersionsMock.restoredVersions }

  get takenPaths() { return this.projectsMock.takenPaths }
  set takenPaths(value: ProjectsMock['takenPaths']) { this.projectsMock.takenPaths = value }
  get createProjectCalls() { return this.projectsMock.createProjectCalls }
  get nextCloneError() { return this.projectsMock.nextCloneError }
  set nextCloneError(value: ProjectsMock['nextCloneError']) { this.projectsMock.nextCloneError = value }
  get gitStatusCalls() { return this.projectsMock.gitStatusCalls }
  set gitStatusCalls(value: ProjectsMock['gitStatusCalls']) { this.projectsMock.gitStatusCalls = value }
  get trustCalls() { return this.projectsMock.trustCalls }

  seedMail(...a: Parameters<MailMock['seed']>): ReturnType<MailMock['seed']> {
    return this.mailMock.seed(...a)
  }
  get machinesList() { return this.machinesMock.machinesList }
  set machinesList(value: MachinesMock['machinesList']) { this.machinesMock.machinesList = value }
  get sshConfig() { return this.machinesMock.sshConfig }
  set sshConfig(value: MachinesMock['sshConfig']) { this.machinesMock.sshConfig = value }
  get probeAnswers() { return this.machinesMock.probeAnswers }
  set probeAnswers(value: MachinesMock['probeAnswers']) { this.machinesMock.probeAnswers = value }
  get reconnectPlan() { return this.machinesMock.reconnectPlan }
  set reconnectPlan(value: MachinesMock['reconnectPlan']) { this.machinesMock.reconnectPlan = value }
  finishReconnect(...args: Parameters<MachinesMock['finishReconnect']>): void { this.machinesMock.finishReconnect(...args) }

  get gitDiffCalls() { return this.gitMock.gitDiffCalls }
  get gitState() { return this.gitMock.gitState }
  set gitState(value: GitMock['gitState']) { this.gitMock.gitState = value }

  get fileOps() { return this.filesMock.fileOps }
  get existsAsked() { return this.filesMock.existsAsked }
  get sessionFiles() { return this.filesMock.sessionFiles }
  get searchError() { return this.filesMock.searchError }
  set searchError(value: FilesMock['searchError']) { this.filesMock.searchError = value }
  get watchedDirs() { return this.filesMock.watchedDirs }
  set watchedDirs(value: FilesMock['watchedDirs']) { this.filesMock.watchedDirs = value }
  get trashed() { return this.filesMock.trashed }
  get mockWorktree() { return this.sessionsMock.mockWorktree }
  set mockWorktree(value: SessionsMock['mockWorktree']) { this.sessionsMock.mockWorktree = value }
  get trashedProjects() { return this.projectsMock.trashedProjects }
  get revealed() { return this.filesMock.revealed }
  get revealedImages() { return this.filesMock.revealedImages }
  get revealedMessageFiles() { return this.filesMock.revealedMessageFiles }

  get terminalState() { return this.terminalsMock.terminalState }
  set terminalState(value: TerminalsMock['terminalState']) { this.terminalsMock.terminalState = value }
  get terminalCreateError() { return this.terminalsMock.createError }
  set terminalCreateError(value: TerminalsMock['createError']) { this.terminalsMock.createError = value }

  get commandRuns() { return this.commandsMock.commandRuns }
  set commandRuns(value: CommandsMock['commandRuns']) { this.commandsMock.commandRuns = value }
  set stopDoesNotEnd(value: boolean) { this.commandsMock.stopDoesNotEnd = value }

  get nextPickedDirectory() { return this.systemMock.nextPickedDirectory }
  set nextPickedDirectory(value: SystemMock['nextPickedDirectory']) { this.systemMock.nextPickedDirectory = value }
  get nextPickedFile() { return this.systemMock.nextPickedFile }
  set nextPickedFile(value: SystemMock['nextPickedFile']) { this.systemMock.nextPickedFile = value }
  get pickedFileAsks() { return this.systemMock.pickedFileAsks }
  get pickFails() { return this.systemMock.pickFails }
  set pickFails(value: SystemMock['pickFails']) { this.systemMock.pickFails = value }
  get notifications() { return this.systemMock.notifications }
  get opened() { return this.systemMock.opened }
  get openedUrls() { return this.systemMock.openedUrls }
  get badge() { return this.systemMock.badge }
  set badge(value: SystemMock['badge']) { this.systemMock.badge = value }
  get windowDrags() { return this.systemMock.windowDrags }
  set windowDrags(value: SystemMock['windowDrags']) { this.systemMock.windowDrags = value }
  get windowAppearance() { return this.systemMock.windowAppearance }
  set windowAppearance(value: SystemMock['windowAppearance']) { this.systemMock.windowAppearance = value }
  get alerts() { return this.systemMock.alerts }
  set alerts(value: SystemMock['alerts']) { this.systemMock.alerts = value }

  get strayProcesses() { return this.keeperMock.strayProcesses }
  set strayProcesses(value: KeeperMock['strayProcesses']) { this.keeperMock.strayProcesses = value }
  get backgroundOn() { return this.keeperMock.backgroundOn }
  set backgroundOn(value: KeeperMock['backgroundOn']) { this.keeperMock.backgroundOn = value }
  get relaunchCheck() { return this.keeperMock.relaunchCheck }
  set relaunchCheck(value: KeeperMock['relaunchCheck']) { this.keeperMock.relaunchCheck = value }
  get relaunches() { return this.keeperMock.relaunches }
  set relaunches(value: KeeperMock['relaunches']) { this.keeperMock.relaunches = value }
  get relaunchFails() { return this.keeperMock.relaunchFails }
  set relaunchFails(value: KeeperMock['relaunchFails']) { this.keeperMock.relaunchFails = value }

  get registryVersion() { return this.updatesMock.registryVersion }
  set registryVersion(value: UpdatesMock['registryVersion']) { this.updatesMock.registryVersion = value }
  get updateChecks() { return this.updatesMock.updateChecks }
  set updateChecks(value: UpdatesMock['updateChecks']) { this.updatesMock.updateChecks = value }
  get updateFails() { return this.updatesMock.updateFails }
  set updateFails(value: UpdatesMock['updateFails']) { this.updatesMock.updateFails = value }
  get applyAnswers() { return this.updatesMock.applyAnswers }
  set applyAnswers(value: UpdatesMock['applyAnswers']) { this.updatesMock.applyAnswers = value }
  get applyReports() { return this.updatesMock.applyReports }
  set applyReports(value: UpdatesMock['applyReports']) { this.updatesMock.applyReports = value }

  set folderTrash(value: { folder: 'trashed' } | { folder: 'stayed'; reason: string }) { this.projectsMock.folderTrash = value }

  get themeFiles() { return this.themesMock.themeFiles }
  set themeFiles(value: ThemesMock['themeFiles']) { this.themesMock.themeFiles = value }
  get themeImportSources() { return this.themesMock.themeImportSources }
  set themeImportSources(value: ThemesMock['themeImportSources']) { this.themesMock.themeImportSources = value }
  get revealedThemes() { return this.themesMock.revealedThemes }

  get workspaceSnapshot() { return this.preferencesMock.workspaceSnapshot }
  set workspaceSnapshot(value: PreferencesMock['workspaceSnapshot']) { this.preferencesMock.workspaceSnapshot = value }
  get uiPrefs() { return this.preferencesMock.uiPrefs }
  set uiPrefs(value: PreferencesMock['uiPrefs']) { this.preferencesMock.uiPrefs = value }

  get searchResults() { return this.messageSearch.searchResults }
  set searchResults(value: MessageSearchMock['searchResults']) { this.messageSearch.searchResults = value }
  get searchMessagesError() { return this.messageSearch.searchMessagesError }
  set searchMessagesError(value: MessageSearchMock['searchMessagesError']) { this.messageSearch.searchMessagesError = value }
  get searchHold() { return this.messageSearch.searchHold }
  set searchHold(value: MessageSearchMock['searchHold']) { this.messageSearch.searchHold = value }

  requestApproval(...args: Parameters<ApprovalsMock['requestApproval']>): ReturnType<ApprovalsMock['requestApproval']> { return this.approvalsMock.requestApproval(...args) }
  raiseHostRequest(...args: Parameters<HostRequestsMock['raiseHostRequest']>): string { return this.hostRequestsMock.raiseHostRequest(...args) }
  withdrawHostRequest(requestId: string): void { this.hostRequestsMock.withdrawHostRequest(requestId) }
  get hostRequestAnswers(): HostRequestsMock['hostRequestAnswers'] { return this.hostRequestsMock.hostRequestAnswers }
  replaceApprovalUnseen(...args: Parameters<ApprovalsMock['replaceApprovalUnseen']>): ReturnType<ApprovalsMock['replaceApprovalUnseen']> { return this.approvalsMock.replaceApprovalUnseen(...args) }
  saveProposal(...args: Parameters<ProposalsMock['saveProposal']>): ReturnType<ProposalsMock['saveProposal']> { return this.proposalsMock.saveProposal(...args) }
  setInstalledVersions(...args: Parameters<AgentVersionsMock['setInstalledVersions']>): ReturnType<AgentVersionsMock['setInstalledVersions']> { return this.agentVersionsMock.setInstalledVersions(...args) }
  emitTerminal(...args: Parameters<TerminalsMock['emitTerminal']>): ReturnType<TerminalsMock['emitTerminal']> { return this.terminalsMock.emitTerminal(...args) }
  emitTerminalExit(...args: Parameters<TerminalsMock['emitTerminalExit']>): ReturnType<TerminalsMock['emitTerminalExit']> { return this.terminalsMock.emitTerminalExit(...args) }
  emitCommandOutput(...args: Parameters<CommandsMock['emitCommandOutput']>): ReturnType<CommandsMock['emitCommandOutput']> { return this.commandsMock.emitCommandOutput(...args) }
  exitCommand(...args: Parameters<CommandsMock['exitCommand']>): ReturnType<CommandsMock['exitCommand']> { return this.commandsMock.exitCommand(...args) }
  setHostBusy(...args: Parameters<KeeperMock['setHostBusy']>): ReturnType<KeeperMock['setHostBusy']> { return this.keeperMock.setHostBusy(...args) }
  agentApply(...args: Parameters<UpdatesMock['agentApply']>): ReturnType<UpdatesMock['agentApply']> { return this.updatesMock.agentApply(...args) }
  offerUpdate(...args: Parameters<UpdatesMock['offerUpdate']>): ReturnType<UpdatesMock['offerUpdate']> { return this.updatesMock.offerUpdate(...args) }
  writeThemeFile(...args: Parameters<ThemesMock['writeThemeFile']>): ReturnType<ThemesMock['writeThemeFile']> { return this.themesMock.writeThemeFile(...args) }
  setConnectionState(...args: Parameters<EventBus['setConnectionState']>): ReturnType<EventBus['setConnectionState']> { return this.bus.setConnectionState(...args) }
  dispose(...args: Parameters<EventBus['dispose']>): ReturnType<EventBus['dispose']> { return this.bus.dispose(...args) }
  setExternalApps(...args: Parameters<AppRegistry['setExternalApps']>): ReturnType<AppRegistry['setExternalApps']> { return this.registry.setExternalApps(...args) }
  recordAppError(...args: Parameters<AppRegistry['recordAppError']>): ReturnType<AppRegistry['recordAppError']> { return this.registry.recordAppError(...args) }
  machineRow(...args: Parameters<MachinesMock['machineRow']>): ReturnType<MachinesMock['machineRow']> { return this.machinesMock.machineRow(...args) }

  placeFile(path: string, text: string): void {
    this.filesMock.memoryFs.place(path, text)
  }
}

export function createMockPlatform(opts?: MockOptions): MockPlatform {
  return new MockPlatform(opts)
}
