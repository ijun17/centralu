import type { HostTenure, RestartPolicy, SessionAppWiring, SessionEvents, SessionProcesses } from './port.js'
import type { SessionAccess } from './session-access.js'
import { hookSession, type HookAnswer, type MiniappHookPort, type HookPart, type HookPort } from './hooks.js'
import type { LaunchInputs } from './launch-inputs.js'
import type { ToolRegistry } from './tool-registry.js'
import type { HostValues, RunningConfig, SessionCore, StartInFlight } from './session-core.js'
import { unfitError } from './tool-fit.js'
import { randomUUID } from 'node:crypto'
import type { CreateSessionParams, RebuildCause, SessionInfo, ToolName } from '@cc/protocol'
import type { SessionContext } from './context/port.js'
import { launchRefusal, sessionLiveDefaults, isAssistantKind, errorMessage, presetFromHub, HANDOFF_FROM_ELSEWHERE } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionApps, SessionHandle } from '../adapters/contract.js'
import type { Worktree } from '../dev-services/git-worktree.js'
import { rpcError } from '../kernel/rpc-error.js'
import { leftText, startFailedOf, type StartFailed } from './start-facts.js'
import { levelAtStart } from './levels.js'
import { recordStartingHub, startedFromHubKey } from '../links/starting-hub.js'
import type { SessionCards } from './cards/port.js'
import type { HandedOffBy, WakeRefused, SessionTexts } from './session-texts.js'
import { truncate, type ExternalConversations } from './external-conversations.js'
import type { SessionHandoff } from './handoff/port.js'
import type { LaunchRecords } from './launch-records.js'
import type { AgentTools } from './ports.js'
import type { ToolQueries } from './tool-queries.js'
import { codeIntelligenceKey, codeIntelligenceOff, freshStartKey, holdsConversation, noteSeat } from './session-facts.js'
import { durationText, withTimeout } from '../timing.js'
import type { ForkBase, SessionWorktree } from './worktree/index.js'
import { NO_AGENT_ADAPTER, quittingNow } from '../kernel/tool-answers.js'
import type { SessionsModules } from './other-modules.js'

function externalMissingReason(label: string, cwd: string): string {
  return (
    `${label} has no record of this conversation under ${cwd} — either it was removed there, ` +
    `or this folder has moved since the session started. The history kept here is still readable, ` +
    `and you can continue in a new session`
  )
}

export type SessionStartsHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'dropSession' | 'emit' | 'handles' | 'meta' | 'putHandle' | 'putSession' | 'starting' | 'store' | 'writeSession'> & Pick<HostValues, 'endpoint'> & { readonly sessionTexts: SessionTexts; readonly hook: HookPort; readonly hookOn: MiniappHookPort['isOn'] }

export type SessionStartsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor' | 'openSession'>
  readonly apps: Pick<SessionAppWiring, 'appAccess' | 'appsFor' | 'appsHub' | 'forgetStart' | 'inheritOnly' | 'lateTexts' | 'startTexts'>
  readonly cards: Pick<SessionCards, 'approvalRules'>
  readonly context: Pick<SessionContext, 'ceilingOf' | 'modelWindows'>
  readonly events: Pick<SessionEvents, 'onEvent' | 'sendFirst' | 'settleState'>
  readonly externals: Pick<ExternalConversations, 'externalGone' | 'holderOf' | 'importHistory' | 'syncImportedHistory'>
  readonly handoffs: Pick<SessionHandoff, 'handoffChildren' | 'handoffNotes' | 'writeNote'>
  readonly launchInputs: Pick<LaunchInputs, 'assistantMemory' | 'assistantSkills' | 'settingFilesFor'>
  readonly launches: Pick<LaunchRecords, 'codeIntelligenceOffFor' | 'openedWithFor' | 'rememberBackgroundTasks' | 'rememberLaunchSettings' | 'rememberToolPrefix' | 'runningCostFor'>
  readonly processes: Pick<SessionProcesses, 'handleSink' | 'leaving' | 'noticeTrustRestart' | 'running'>
  readonly restartPolicy: Pick<RestartPolicy, 'backgroundUnknown' | 'continuingTurns' | 'restartReasons' | 'trustRestartNotice'>
  readonly tenure: Pick<HostTenure, 'lettingGo'>
  readonly toolQueries: Pick<ToolQueries, 'listCommands'>
  readonly toolRegistry: Pick<ToolRegistry, 'readyToStart' | 'toolLabel' | 'versionHint'>
  readonly tools: Pick<AgentTools, 'calls' | 'roleText'>
  readonly worktree: Pick<SessionWorktree, 'worktrees'>
}

type NewSession = Omit<CreateSessionParams, 'projectId' | 'tool'> & {
  projectId: string | null
  tool: ToolName | null
  kind?: Exclude<SessionInfo['kind'], 'coordinator'>
  initialFrom?: { sessionId: string; name: string }
  handedOffBy?: (successorId: string) => HandedOffBy
  fromScript?: { credential: string }
  personsPick?: true
  appId?: string | null
  askedBy?: string
  startTexts?: HookPart[]
  lsp?: boolean
  onSetupProblems?: (problems: string[]) => void
  onWorktreeBase?: (note: string) => void
  startedByHub?: Parameters<typeof recordStartingHub>[2]
}

type BringUp = {
  adapter: AgentAdapter
  cwd: string
  resumeExternalId: string | null
  imported: boolean
  noCodeIntelligence: boolean
  inheritsHandoff: boolean
  cause: RebuildCause
  stillWanted: () => void
  record: (taken: Partial<SessionInfo>) => void
  announce?: (handle: SessionHandle, agentVersion: string | null) => void
  lateEnded?: () => Promise<void>
}

class StartUnanswered extends Error {
  constructor(tool: ToolName) {
    super(`Starting ${tool} did not finish within ${durationText(START_LIMIT_MS)}`)
  }
}

class WakeWithdrawn extends Error {
  constructor(readonly why: WakeRefused) {
    super(why.why)
  }
}

export class SessionStarts {
  readonly creating = new Set<Promise<SessionInfo>>()

  constructor(
    private readonly host: SessionStartsHost,
    private readonly own: () => SessionStartsOwn,
    private readonly modules: () => Pick<SessionsModules, 'preferences' | 'projects' | 'usage'>,
  ) {}

  untrusted(projectId: string | null): string | null {
    return projectId === null ? null : this.modules().projects.registry.trustGate(null, projectId, 'starting sessions')
  }

  createSession(params: NewSession): Promise<SessionInfo> {
    const creating = this.create(params).finally(() => this.creating.delete(creating))
    this.creating.add(creating)
    return creating
  }

  private async create(params: NewSession): Promise<SessionInfo> {
    const stillWanted = () => {
      if (this.own().tenure.lettingGo()) throw rpcError(quittingNow(), 'refused', { data: { reason: 'quitting', step: 'quitting', cause: '', left: [] } })
    }
    stillWanted()
    const original = params.handoff?.fromSessionId
    const from = original ? this.host.meta.get(original) : undefined
    const seat = noteSeat(params.projectId, isAssistantKind(params.kind))
    if (original && (!seat || !from || noteSeat(from.projectId, isAssistantKind(from.kind)) !== seat)) {
      throw rpcError(HANDOFF_FROM_ELSEWHERE)
    }
    const askedBy = params.askedBy ?? (from?.askedBy && this.host.meta.get(from.askedBy)?.projectId === params.projectId ? from.askedBy : undefined)
    const limitedBy = from ?? (askedBy ? this.host.meta.get(askedBy) : undefined)
    if (!params.tool) {
      throw rpcError(NO_AGENT_ADAPTER, 'tool_not_installed')
    }
    const adapter = this.host.adapters.get(params.tool)
    if (!adapter) throw rpcError(`Unknown tool: ${params.tool}`, 'tool_not_installed')

    if (params.resumeExternalId) {
      const holder = this.own().externals.holderOf(params.resumeExternalId)
      if (holder) {
        throw rpcError(`This conversation is already open in the "${holder.name}" session — continue there`)
      }
    }

    const id = randomUUID()
    const permissionPreset = presetFromHub(params, this.modules().preferences.store.uiPreferences())

    const start: StartInFlight = { projectId: params.projectId, cwd: params.cwd, row: null, early: [] }
    this.host.starting.set(id, start)
    let worktree: Worktree | null = null
    let setupProblems: string[] = []
    let branchWasThere = false
    let fallbackBase: string | null = null
    if (params.worktree && params.projectId) {
      let base: ForkBase
      try {
        ;({ worktree, setupProblems, base, branchWasThere } = await this.own().worktree.worktrees.createWorktree({ ...params, projectId: params.projectId }, id))
      } catch (e) {
        this.host.starting.delete(id)
        throw e
      }
      params.onWorktreeBase?.(base.note)
      if (base.unfetched) fallbackBase = base.note
    }

    const cwd = worktree?.path ?? params.cwd
    start.cwd = cwd

    const namedByBranch = worktree && params.worktreeBranch ? worktree.branch : null
    const info: SessionInfo = {
      id, projectId: params.projectId, kind: params.kind ?? 'worker', tool: params.tool, externalId: null,
      scopeSessionIds: null, roleAppend: null,
      appId: params.appId ?? null,
      ...(askedBy ? { askedBy } : {}),
      name:
        namedByBranch ??
        (params.initialPrompt && !params.fromScript ? truncate(params.initialPrompt) : (worktree?.branch ?? 'New session')),
      autoNamed: !namedByBranch, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt: Date.now(), waitingSince: null, live: true,
      model: params.model ?? null, effort: params.effort ?? null,
      verbosity: params.verbosity ?? null,
      serviceTier: params.serviceTier ?? null,
      permissionPreset,
      importedFrom: params.importHistory ? (params.resumeExternalId ?? null) : null,
      worktree,
      parentSessionId: worktree && params.askedBy ? params.askedBy : null,
      ...(params.fromHub ? { startedFromHub: true } : {}),
      ...sessionLiveDefaults(),
    }
    info.level = from ? (from.level ?? null) : levelAtStart(info, this.host.meta)
    if ((params.personsPick || from?.starred) && !isAssistantKind(info.kind)) info.starred = true

    let handle: SessionHandle
    const discard = async () => (worktree && params.projectId ? this.own().worktree.worktrees.discardNewWorktree(params.cwd, worktree, params.projectId, branchWasThere) : [])
    start.row = info
    this.own().apps.inheritOnly(id, limitedBy)
    try {
      const { parts, late } = await this.startTexts(info, params)
      this.own().apps.startTexts.keep(id, parts)
      this.own().apps.lateTexts.wait(id, late, { project: info.projectId, hadInput: false })
      stillWanted()
      if (params.handoff?.fromSessionId) this.own().apps.appAccess?.carry(params.handoff.fromSessionId, id)
      const noCodeIntelligence = codeIntelligenceOff({
        kind: info.kind,
        appId: info.appId ?? null,
        askedBy: info.askedBy ?? null,
        ...(params.lsp !== undefined ? { lsp: params.lsp } : {}),
      })
      handle = await this.bringUp(info, {
        adapter,
        cwd,
        resumeExternalId: params.resumeExternalId ?? null,
        imported: !!params.resumeExternalId,
        noCodeIntelligence,
        inheritsHandoff: !!params.handoff?.fromSessionId,
        cause: params.resumeExternalId ? 'new_process' : 'cold_start',
        stillWanted,
        record: (taken) => {
          Object.assign(info, taken)
          this.host.putSession(info)
          this.host.store.sessions.upsertSession(info)
          if (noCodeIntelligence) this.host.store.settings.setAppSetting(codeIntelligenceKey(id), 'off')
          if (params.fromHub) this.host.store.settings.setAppSetting(startedFromHubKey(id), 'true')
          if (params.fromHub && params.startedByHub) recordStartingHub(this.host.store.settings, id, params.startedByHub)
          this.host.store.sessions.setSessionCwd(id, cwd)
        },
        lateEnded: async () => {
          await discard().catch((e: unknown) => console.error(`[agent-host] the worktree of ${id.slice(0, 8)}, which did not start, could not be removed: ${errorMessage(e)}`))
        },
      })
    } catch (err) {
      this.host.starting.delete(id)
      this.own().apps.forgetStart(id)
      if (params.handoff?.fromSessionId) this.own().apps.appsHub?.sessionGone(id)
      if (this.host.meta.has(id)) await this.dropUnheard(id)
      const left = err instanceof StartUnanswered ? [] : await discard()
      const msg = errorMessage(err)
      const code: unknown = Reflect.get(Object(err), 'code')
      const quitting = startFailedOf(err).step === 'quitting'
      const kept = code === 'not_logged_in' || code === 'tool_not_installed' ? code : quitting ? 'refused' : 'internal'
      const fact: StartFailed = quitting ? { step: 'quitting', cause: '', left } : { step: 'start', cause: msg, left }
      throw rpcError(`Could not start ${params.tool} session: ${msg}${left.length ? ` (${leftText(left)})` : ''}`, kept, { data: quitting ? { reason: 'quitting', ...fact } : fact })
    }

    this.host.starting.delete(id)
    this.host.emit({ type: 'session_created', sessionId: id, session: info })
    if (params.projectId && params.personsPick) {
      const owner = this.modules().projects.registry.projectRow(params.projectId)
      if (owner && owner.defaultTool !== params.tool) {
        this.host.store.projects.setProjectDefaultTool(params.projectId, params.tool)
        this.host.emit({ type: 'projects_changed' })
      }
    }
    for (const e of start.early) this.own().events.onEvent(e)
    if (worktree && setupProblems.length) {
      this.own().events.onEvent({
        type: 'notice',
        sessionId: id,
        level: 'warning',
        from: 'Centralu',
        label: 'worktree setup',
        text: this.host.sessionTexts.worktreeSetupNotice(setupProblems),
      })
      params.onSetupProblems?.(setupProblems)
    }
    if (fallbackBase) {
      this.own().events.onEvent({ type: 'notice', sessionId: id, level: 'warning', from: 'Centralu', label: 'worktree setup', text: fallbackBase })
    }

    if (params.importHistory && params.resumeExternalId) {
      await this.own().externals.importHistory(info, adapter, params.resumeExternalId, params.cwd)
      if (!holdsConversation(info, params.resumeExternalId)) {
        if (!info.externalId) this.forgetConversation(info)
        return info
      }
    }

    if (handle.externalId) {
      this.host.writeSession(info, { externalId: handle.externalId })
      this.host.store.sessions.upsertSession(info)
    }

    void this.own().toolQueries.listCommands(id).catch(() => {})

    if (params.handoff) {
      const { from, fromSessionId } = params.handoff
      let { note } = params.handoff
      const moved = fromSessionId
        ? [
            ...this.own().handoffs.handoffChildren.moveChildren(fromSessionId, id, params.handoff.removesOriginal ? 'goes' : 'kept', params.handedOffBy?.(id)),
            ...this.own().handoffs.handoffChildren.carriedApps(id),
          ]
        : []
      if (moved.length) {
        const movedBlock = this.host.sessionTexts.movedWork(moved)
        note = movedBlock + this.host.sessionTexts.shiftPartLines(note, movedBlock.split('\n').length - 1)
        try {
          if (fromSessionId && seat) this.own().handoffs.writeNote(seat, fromSessionId, note)
        } catch (e) {
          console.error(`[agent-host] handoff note not rewritten with the moved children: ${errorMessage(e)}`)
        }
      }
      const seq = this.host.store.messages.nextSeq(id)
      this.host.store.messages.appendMessages([
        {
          sessionId: id,
          seq,
          role: 'system',
          kind: 'marker',
          payload: { type: 'handoff', sessionId: id, seq, from, note, fromSessionId },
          ts: Date.now(),
        },
      ])
      this.host.writeSession(info, { lastSeq: seq })
      this.host.emit({ type: 'handoff', sessionId: id, seq, from })
    }
    if (params.initialPrompt) {
      const seq = this.host.store.messages.nextSeq(id)
      const from = params.initialFrom
      this.host.store.messages.appendMessages([
        { sessionId: id, seq, role: 'user', kind: 'text', payload: { text: params.initialPrompt, ...(from ? { from } : {}), ...(params.fromScript ? { fromScript: params.fromScript } : {}) }, ts: Date.now() },
      ])
      this.host.writeSession(info, { lastSeq: seq, lastReadSeq: seq })
      this.host.store.sessions.upsertSession(info)
      this.host.emit({ type: 'user_message', sessionId: id, seq, text: params.initialPrompt, ...(from ? { from } : {}), ...(params.fromScript ? { fromScript: params.fromScript } : {}) })
      await this.own().events.sendFirst(
        id,
        params.fromScript ? 'script' : params.handoff ? 'centralu' : from ? 'mail' : 'person',
        params.initialPrompt,
        params.fromScript ? this.host.sessionTexts.scriptMessageFrame(params.fromScript.credential, params.initialPrompt) : params.initialPrompt,
      )
    }
    return info
  }

  private async startTexts(info: SessionInfo, params: NewSession): Promise<Pick<HookAnswer, 'parts' | 'late'>> {
    if (params.fromHub?.startTexts) return { parts: params.fromHub.startTexts, late: [] }
    const { parts, late } = params.startTexts ? { parts: params.startTexts, late: [] } : await this.askedAtStart(info, params)
    return { parts: parts.filter((p) => this.host.hookOn('session.start', p.miniapp, info.projectId)), late }
  }

  private async askedAtStart(info: SessionInfo, params: NewSession): Promise<Pick<HookAnswer, 'parts' | 'late'>> {
    const assistant = params.handedOffBy ? (params.initialFrom?.sessionId ?? null) : null
    const by = params.appId ? 'miniapp' : params.fromHub || assistant ? 'agent' : 'person'
    const said = await this.host.hook('session.start', hookSession(info), { by, askedBy: assistant ?? info.askedBy ?? null, worktree: info.worktree != null, machine: null })
    if (said?.refused) throw new Error(said.refused)
    return said ?? { parts: [], late: [] }
  }

  private async bringUp(m: SessionInfo, how: BringUp): Promise<SessionHandle> {
    const { adapter, cwd } = how
    const { id, tool } = m
    let apps: SessionApps | undefined
    let handle: SessionHandle | undefined
    let announced = false
    try {
      await this.own().toolRegistry.readyToStart(tool)
      how.stillWanted()
      this.refuseUntrusted(m)
      const agentVersion = this.own().toolRegistry.versionHint(tool)
      this.host.writeSession(m, { agentVersion })
      apps = this.own().apps.appsFor(m)
      const from = this.own().processes.handleSink()
      const launched: RunningConfig = { model: m.model, effort: m.effort, verbosity: m.verbosity, serviceTier: m.serviceTier, permissionPreset: m.permissionPreset }
      const creating = startFit(adapter, this.launchOptions(m, launched, how, apps), from.sink)
      handle = await withTimeout(creating, START_LIMIT_MS, () => {
        const closed = creating.then((h) => (from.own(h), h.dispose())).catch(() => {})
        this.endsLate(m, cwd, closed.then(how.lateEnded))
        return new StartUnanswered(tool)
      })
      from.own(handle)
      how.stillWanted()
      this.refuseUntrusted(m)
      how.record(this.modules().preferences.adoptOpenedSettings(handle, m, launched, how.imported))
      this.host.putHandle(id, handle)
      this.own().launches.rememberToolPrefix(id)
      this.own().launches.rememberLaunchSettings(m, cwd)
      this.own().restartPolicy.backgroundUnknown.delete(id)
      this.own().launches.rememberBackgroundTasks(m)
      this.own().processes.running.set(id, launched)
      handle.applyRules?.(this.own().cards.approvalRules.rulesFor(id, m.projectId))
      this.modules().usage.ledger.note(id, this.own().restartPolicy.restartReasons.get(id) ?? how.cause)
      this.own().restartPolicy.restartReasons.delete(id)
      this.own().restartPolicy.trustRestartNotice.delete(id)
      announced = true
      how.announce?.(handle, agentVersion)
      return handle
    } catch (err) {
      if (handle) await this.takeDown(id, handle, announced)
      apps?.close()
      this.own().context.modelWindows.forget(id)
      throw err
    }
  }

  private endsLate(m: Readonly<SessionInfo>, cwd: string, ending: Promise<void>): void {
    const key = randomUUID()
    const ended = ending.finally(() => this.host.starting.delete(key))
    this.host.starting.set(key, { projectId: m.projectId, cwd, row: null, early: [], ended })
  }

  private refuseUntrusted(m: Readonly<SessionInfo>): void {
    const untrusted = this.untrusted(m.projectId)
    if (!untrusted) return
    this.own().processes.noticeTrustRestart(m.id)
    throw rpcError(untrusted, 'refused', { retryable: false })
  }

  private async takeDown(id: string, handle: SessionHandle, announced: boolean): Promise<void> {
    if (this.host.handles.get(id) === handle) {
      this.host.dropHandle(id)
      this.own().processes.running.delete(id)
    }
    await handle.dispose().catch(() => {})
    if (announced) this.host.emit({ type: 'session_live', sessionId: id, live: false })
  }

  private async dropUnheard(id: string): Promise<void> {
    this.host.dropSession(id)
    try {
      this.host.store.trash.moveToTrash(id, { projectId: null, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false })
      await this.host.store.trash.purgeSession(id)
    } catch (e) {
      console.error(`[agent-host] the row of ${id.slice(0, 8)}, which did not start, could not be removed: ${errorMessage(e)}`)
    }
  }

  private autoCompactFor(m: Readonly<SessionInfo>): Pick<CreateSessionOpts, 'autoCompactTokens'> {
    const tokens = this.own().context.ceilingOf(m)
    this.own().context.modelWindows.started(m.id, tokens === null ? null : (this.host.adapters.get(m.tool)?.windowCeilingFor?.(tokens) ?? null), false)
    if (m.context?.compactAt !== undefined) {
      const { compactAt: _before, ...rest } = m.context
      this.host.writeSession(m, { context: rest })
    }
    return tokens === null ? {} : { autoCompactTokens: tokens }
  }

  private launchOptions(m: SessionInfo, launched: RunningConfig, how: BringUp, apps: SessionApps | undefined): CreateSessionOpts {
    const past = isAssistantKind(m.kind) ? this.own().launchInputs.assistantMemory(m.id) : ''
    return {
      sessionId: m.id,
      cwd: how.cwd,
      model: launched.model ?? undefined,
      effort: launched.effort ?? undefined,
      verbosity: launched.verbosity ?? undefined,
      serviceTier: launched.serviceTier ?? undefined,
      ...this.autoCompactFor(m),
      permissionPreset: launched.permissionPreset,
      resumeExternalId: how.resumeExternalId ?? undefined,
      runningCost: this.own().launches.runningCostFor(m.id, !!how.resumeExternalId),
      openedWith: this.own().launches.openedWithFor(m.id, how.resumeExternalId),
      ...(how.resumeExternalId && m.goal ? { knownGoal: m.goal } : {}),
      ...(m.agentVersion ? { agentVersion: m.agentVersion } : {}),
      ...this.own().launchInputs.settingFilesFor(m),
      ...(how.noCodeIntelligence ? { noCodeIntelligence: true } : {}),
      ...this.own().handoffs.handoffNotes.handoffReadDirs(m, how.inheritsHandoff),
      centraluTools: this.own().tools.calls(m),
      systemPromptAppend: [this.own().tools.roleText(m, { skills: () => this.own().launchInputs.assistantSkills(), past }), this.own().apps.startTexts.atLaunch(m.id)].filter(Boolean).join('\n\n') || undefined,
      centraluBridge: bridgeOf(this.host.endpoint?.(m.id)),
      hostAccess: hostAccessOf(this.host.endpoint?.(m.id)),
      apps,
    }
  }

  forgetConversation(m: Readonly<SessionInfo>, changes: Partial<SessionInfo> = {}): void {
    const { store } = this.host
    const fields = { ...changes, externalId: null, importedFrom: null }
    store.together(() => {
      store.settings.setAppSetting(freshStartKey(m.id), String(store.messages.loadMessages(m.id, 1)[0]?.seq ?? 0))
      store.sessions.upsertSession({ ...m, ...fields })
    })
    this.host.writeSession(m, fields)
  }

  private async startOver(m: Readonly<SessionInfo>, tool: ToolName): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean } | null> {
    if (m.importedFrom || this.host.store.messages.hasAgentRows(m.id)) return null
    if (this.own().processes.leaving.has(m.id) || !this.host.meta.has(m.id) || m.tool !== tool) return null
    console.error(`[agent-host] ${m.id.slice(0, 8)} tool=${m.tool}: conversation ${m.externalId ?? '?'} is gone and the agent wrote nothing here, starting a new one`)
    this.forgetConversation(m)
    return this.doResumeSession(m.id, true)
  }

  async doResumeSession(
    sessionId: string,
    startedOver = false,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }> {
    const m = this.own().access.openSession(sessionId)

    if (this.host.handles.has(sessionId)) return { session: m, resumed: true }

    const tool = m.tool
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noAdapter', tool: m.tool }) }
    if (!adapter.capabilities.resume) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noResume', tool: m.tool }) }
    const resumeId = m.externalId ?? m.importedFrom

    if (!resumeId && this.host.store.messages.conversationAfter(m.id, this.host.store.settings.wholeNumberSetting(freshStartKey(m.id)) ?? -1)) {
      return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'lostId' }) }
    }

    const project = m.projectId === null ? null : this.modules().projects.registry.projectRow(m.projectId)
    if (m.projectId !== null && !project) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noProject' }) }
    const cwd = this.own().access.cwdFor(m)

    if (resumeId) {
      const holder = this.own().externals.holderOf(resumeId, sessionId)
      if (holder) {
        return {
          session: m,
          resumed: false,
          reason: this.host.sessionTexts.wakeRefused({ why: 'held', by: holder.name }),
          lockedElsewhere: true,
        }
      }
    }

    const t0 = Date.now()
    const gone = await this.own().externals.externalGone(m, cwd)
    const tCheck = Date.now() - t0
    if (gone) {
      return { session: m, resumed: false, reason: externalMissingReason(this.own().toolRegistry.toolLabel(m.tool), cwd) }
    }

    const tStartFrom = Date.now()
    try {
      await this.bringUp(m, {
        adapter,
        cwd,
        resumeExternalId: resumeId,
        imported: m.importedFrom != null,
        noCodeIntelligence: this.own().launches.codeIntelligenceOffFor(sessionId),
        inheritsHandoff: this.host.store.handoffs.inheritsHandoff(sessionId),
        cause: 'new_process',
        stillWanted: () => {
          const withdrawn = this.withdrawn(m, tool, resumeId)
          if (withdrawn) throw new WakeWithdrawn(withdrawn)
        },
        record: (taken) => {
          if (!Object.keys(taken).length) return
          this.host.writeSession(m, taken)
          this.host.store.sessions.upsertSession(m)
          this.host.emit({ type: 'settings_changed', sessionId, model: m.model, effort: m.effort, verbosity: m.verbosity, serviceTier: m.serviceTier, by: 'tool' })
        },
        announce: (handle, agentVersion) => {
          this.host.emit({ type: 'session_live', sessionId, live: true })
          if (agentVersion && m.agentVersion === agentVersion) this.host.emit({ type: 'agent_version', sessionId, version: agentVersion })
          if (handle.externalId && handle.externalId !== m.externalId) this.host.writeSession(m, { externalId: handle.externalId })
          if (this.own().restartPolicy.continuingTurns.has(sessionId)) {
            this.host.store.sessions.upsertSession(m)
            this.host.emit({ type: 'state_change', sessionId, state: m.state, reason: 'continued' })
          } else {
            this.own().events.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'resumed' })
          }
        },
      })
    } catch (err) {
      if (err instanceof WakeWithdrawn) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused(err.why) }
      const toldGone = err instanceof Error && Reflect.get(err, 'code') === 'conversation_gone'
      if (toldGone && !startedOver) {
        const again = await this.startOver(m, tool)
        if (again) return again
      }
      const gone = toldGone || (await withTimeout(this.own().externals.externalGone(m, cwd), GONE_CHECK_MS, 'Checking the tool').catch(() => false))
      if (gone) {
        return { session: m, resumed: false, reason: externalMissingReason(this.own().toolRegistry.toolLabel(m.tool), cwd) }
      }
      const locked = (err as { code?: string }).code === 'conversation_locked'
      return { session: m, resumed: false, reason: errorMessage(err), lockedElsewhere: locked || undefined }
    }
    const tStart = Date.now() - tStartFrom
    void this.own().toolQueries.listCommands(sessionId).catch(() => {})

    let tCatchup = 0
    let added = 0
    if (project) {
      const tCatchupFrom = Date.now()
      const catchingUp = this.own().externals.syncImportedHistory(m, adapter)
      added = await withTimeout(catchingUp, 10_000, 'History catch-up').catch(() => {
        void catchingUp.then((late) => {
          if (late > 0 && this.host.meta.has(sessionId)) this.host.emit({ type: 'history_synced', sessionId, added: late })
        }, () => {})
        return 0
      })
      tCatchup = Date.now() - tCatchupFrom
      if (added > 0) this.host.emit({ type: 'history_synced', sessionId, added })
    }
    console.error(
      `[agent-host] resumed ${sessionId.slice(0, 8)} tool=${m.tool} ` +
        `check=${tCheck}ms start=${tStart}ms catchup=${tCatchup}ms added=${added} total=${Date.now() - t0}ms`,
    )
    return { session: m, resumed: true }
  }

  private withdrawn(m: Readonly<SessionInfo>, tool: ToolName, resumeId: string | null | undefined): WakeRefused | null {
    const leaving = this.own().processes.leaving.get(m.id)
    if (leaving) return leaving
    if (!this.host.meta.has(m.id)) return { why: 'deleted' }
    if (m.tool !== tool || (resumeId && !holdsConversation(m, resumeId))) return { why: 'switched' }
    return this.own().tenure.lettingGo() ? { why: 'quitting' } : null
  }
}

function startFit(adapter: AgentAdapter, opts: CreateSessionOpts, sink: EventSink): Promise<SessionHandle> {
  const reason = launchRefusal(adapter.capabilities, adapter.descriptor.label, { projectTrusted: opts.projectTrusted, noSettingFiles: opts.noSettingFiles })
  return reason ? Promise.reject(unfitError(reason)) : adapter.createSession(opts, sink)
}

const GONE_CHECK_MS = 15_000

const START_LIMIT_MS = 150_000

function bridgeOf(e: { url: string; token: string } | null | undefined): { url: string; token: string } | undefined {
  return e ? { url: e.url, token: e.token } : undefined
}

function hostAccessOf(e: { url: string; credential?: string } | null | undefined): { url: string; credential: string } | undefined {
  return e?.credential ? { url: e.url, credential: e.credential } : undefined
}
