import type { RunningConfig, SessionCore } from './session-core.js'
import { unfitError } from './tool-fit.js'
import type { RestartPolicy } from './restart-policy.js'
import type { SessionRecord } from './session-record.js'
import { randomUUID } from 'node:crypto'
import type { CreateSessionParams, SessionInfo, ToolName } from '@cc/protocol'
import type { SessionContext } from './context/port.js'
import { launchRefusal, sessionLiveDefaults, isAssistantKind, errorMessage, presetFromHub, HANDOFF_FROM_ELSEWHERE } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionApps, SessionHandle } from '../adapters/contract.js'
import type { Worktree } from '../dev-services/git-worktree.js'
import { rpcError } from '../kernel/rpc-error.js'
import { leftText, startFailedOf, type StartFailed } from './start-facts.js'
import { levelAtStart } from './levels.js'
import { recordStartingHub, startedFromHubKey } from '../links/starting-hub.js'
import type { HostCardsHost, SessionCards } from './cards/index.js'
import type { HandedOffBy, WakeRefused, SessionTexts } from './session-texts.js'
import { truncate, type ExternalConversations } from './external-conversations.js'
import type { SessionHandoff } from './handoff/index.js'
import type { LaunchRecords, LaunchRecordsHost } from './launch-records.js'
import type { RestartHost } from './restart-policy.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { SessionRecordHost } from './session-record.js'
import type { AgentTools } from './ports.js'
import type { ToolQueries } from './tool-queries.js'
import { codeIntelligenceKey, codeIntelligenceOff, freshStartKey, noteSeat } from './session-facts.js'
import { withTimeout } from '../timing.js'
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

export type SessionStartsHost = Pick<SessionCore, 'adapters' | 'emit' | 'handles' | 'meta' | 'onEvent' | 'putHandle' | 'putSession' | 'store' | 'writeSession'> &
  {
    readonly running: Map<string, RunningConfig>
  } &
  {
    cwdFor: (m: SessionInfo) => string
    readonly sessionTexts: SessionTexts
  } &
  Pick<SessionRecordHost, 'modelWindows'> &
  { readonly record: SessionRecord; readonly restartPolicy: RestartPolicy } &
  Pick<RestartHost, 'lettingGo'> &
  Pick<HostCardsHost, 'settleState'> &
  Pick<LaunchRecordsHost, 'settingFilesFor'> & {
    readonly context: Pick<SessionContext, 'ceilingOf'>
    readonly apps: SessionAppWiring
    readonly cardRests: SessionCards['cardRests']
    readonly endpoint: ((sessionId: string) => { url: string; token: string } | null) | undefined
    readonly externals: ExternalConversations
    handleSink: () => { sink: EventSink; own: (h: SessionHandle) => void }
    readonly handoffChildren: SessionHandoff['handoffChildren']
    readonly handoffNotes: SessionHandoff['handoffNotes']
    writeHandoffNote: SessionHandoff['writeNote']
    readonly launches: LaunchRecords
    readonly leaving: Map<string, WakeRefused>
    listCommands: ToolQueries['listCommands']
    openSession: (sessionId: string) => Readonly<SessionInfo>
    assistantMemory: (sessionId: string) => string
    readonly approvalRules: Pick<SessionCards['approvalRules'], 'rulesFor'>
    assistantSkills: () => readonly { name: string; content: string }[]
    toolLabel: (tool: ToolName) => string
    readonly tools: AgentTools
    versionHint: (tool: ToolName) => string | null
    readyToStart: (tool: ToolName) => Promise<void>
    readonly worktrees: Pick<SessionWorktree['worktrees'], 'createWorktree' | 'discardNewWorktree'>
  }

export class SessionStarts {
  constructor(
    private readonly host: SessionStartsHost,
    private readonly modules: () => Pick<SessionsModules, 'preferences' | 'projects' | 'usage'>,
  ) {}

  untrusted(projectId: string | null): string | null {
    return projectId === null ? null : this.modules().projects.registry.trustGate(null, projectId, 'starting sessions')
  }

  async createSession(
    params: Omit<CreateSessionParams, 'projectId' | 'tool'> & {
      projectId: string | null
      tool: ToolName | null
      kind?: Exclude<SessionInfo['kind'], 'coordinator'>
      initialFrom?: { sessionId: string; name: string }
      handedOffBy?: (successorId: string) => HandedOffBy
      fromScript?: { credential: string }
      personsPick?: true
      appId?: string | null
      askedBy?: string
      lsp?: boolean
      onSetupProblems?: (problems: string[]) => void
      onWorktreeBase?: (note: string) => void
      startedByHub?: Parameters<typeof recordStartingHub>[2]
    },
  ): Promise<SessionInfo> {
    const original = params.handoff?.fromSessionId
    const from = original ? this.host.meta.get(original) : undefined
    const seat = noteSeat(params.projectId, isAssistantKind(params.kind))
    if (original && (!seat || !from || noteSeat(from.projectId, isAssistantKind(from.kind)) !== seat)) {
      throw rpcError(HANDOFF_FROM_ELSEWHERE)
    }
    const askedBy = params.askedBy ?? (from?.askedBy && this.host.meta.get(from.askedBy)?.projectId === params.projectId ? from.askedBy : undefined)
    if (!params.tool) {
      throw rpcError(NO_AGENT_ADAPTER, 'tool_not_installed')
    }
    const adapter = this.host.adapters.get(params.tool)
    if (!adapter) throw rpcError(`Unknown tool: ${params.tool}`, 'tool_not_installed')

    if (params.resumeExternalId) {
      const holder = this.host.externals.holderOf(params.resumeExternalId)
      if (holder) {
        throw rpcError(`This conversation is already open in the "${holder.name}" session — continue there`)
      }
    }

    const id = randomUUID()
    const permissionPreset = presetFromHub(params, this.modules().preferences.store.uiPreferences())

    let worktree: Worktree | null = null
    let setupProblems: string[] = []
    let branchWasThere = false
    let fallbackBase: string | null = null
    if (params.worktree && params.projectId) {
      let base: ForkBase
      this.host.record.startingIn.set(id, { projectId: params.projectId, cwd: params.cwd })
      try {
        ;({ worktree, setupProblems, base, branchWasThere } = await this.host.worktrees.createWorktree({ ...params, projectId: params.projectId }, id))
      } catch (e) {
        this.host.record.startingIn.delete(id)
        throw e
      }
      params.onWorktreeBase?.(base.note)
      if (base.unfetched) fallbackBase = base.note
    }

    const cwd = worktree?.path ?? params.cwd
    this.host.record.startingIn.set(id, { projectId: params.projectId, cwd })
    const agentVersion = await this.versionToStart(params.tool)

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
      agentVersion,
    }
    info.level = from ? (from.level ?? null) : levelAtStart(info, this.host.meta)
    if ((params.personsPick || from?.starred) && !isAssistantKind(info.kind)) info.starred = true

    let handle: SessionHandle
    let apps: SessionApps | undefined
    let noCodeIntelligence = false
    this.host.record.unborn.set(id, [])
    const started = this.host.tools.starting(info)
    try {
      const role = this.host.tools.roleOfRow(info)
      this.host.apps.starting.set(id, { permissionPreset, role })
      if (params.handoff?.fromSessionId) this.host.apps.appAccess?.carry(params.handoff.fromSessionId, id)
      apps = this.host.apps.appsFor(info)
      noCodeIntelligence = codeIntelligenceOff({
        kind: info.kind,
        appId: info.appId ?? null,
        askedBy: info.askedBy ?? null,
        ...(params.lsp !== undefined ? { lsp: params.lsp } : {}),
      })
      const from = this.host.handleSink()
      handle = await startFit(
        adapter,
        this.launchOptions(info, {
          tool: params.tool, cwd, model: params.model, effort: params.effort,
          verbosity: params.verbosity,
          serviceTier: params.serviceTier,
          permissionPreset, resumeExternalId: params.resumeExternalId,
          noCodeIntelligence,
          inheritsHandoff: !!params.handoff?.fromSessionId,
          apps,
        }),
        from.sink,
        this.untrusted(info.projectId),
      )
      from.own(handle)
      if (this.host.lettingGo) {
        await handle.dispose().catch(() => {})
        throw rpcError(quittingNow(), 'refused', { data: { reason: 'quitting', step: 'quitting', cause: '', left: [] } })
      }
    } catch (err) {
      this.host.apps.starting.delete(id)
      started()
      if (params.handoff?.fromSessionId) this.host.apps.appsHub?.sessionGone(id)
      this.host.record.unborn.delete(id)
      this.host.record.startingIn.delete(id)
      this.host.modelWindows.forget(id)
      apps?.close()
      const left = worktree && params.projectId ? await this.host.worktrees.discardNewWorktree(params.cwd, worktree, params.projectId, branchWasThere) : []
      const msg = errorMessage(err)
      const code: unknown = Reflect.get(Object(err), 'code')
      const quitting = startFailedOf(err).step === 'quitting'
      const kept = code === 'not_logged_in' || code === 'tool_not_installed' ? code : quitting ? 'refused' : 'internal'
      const fact: StartFailed = quitting ? { step: 'quitting', cause: '', left } : { step: 'start', cause: msg, left }
      throw rpcError(`Could not start ${params.tool} session: ${msg}${left.length ? ` (${leftText(left)})` : ''}`, kept, { data: quitting ? { reason: 'quitting', ...fact } : fact })
    }

    Object.assign(info, this.modules().preferences.adoptOpenedSettings(handle, info, { model: info.model, effort: info.effort }, !!params.resumeExternalId))
    this.host.putSession(info)
    this.host.apps.starting.delete(id)
    started()
    this.host.store.sessions.upsertSession(info)
    if (noCodeIntelligence) this.host.store.settings.setAppSetting(codeIntelligenceKey(id), 'off')
    if (params.fromHub) this.host.store.settings.setAppSetting(startedFromHubKey(id), 'true')
    if (params.fromHub && params.startedByHub) recordStartingHub(this.host.store.settings, id, params.startedByHub)
    this.host.store.sessions.setSessionCwd(id, cwd)
    this.host.launches.rememberToolPrefix(id)
    this.host.launches.rememberLaunchSettings(info, cwd)
    this.host.emit({ type: 'session_created', sessionId: id, session: info })
    if (params.projectId && params.personsPick) {
      const owner = this.modules().projects.registry.projectRow(params.projectId)
      if (owner && owner.defaultTool !== params.tool) {
        this.host.store.projects.setProjectDefaultTool(params.projectId, params.tool)
        this.host.emit({ type: 'projects_changed' })
      }
    }
    this.host.putHandle(id, handle)
    this.host.launches.rememberBackgroundTasks(info)
    this.modules().usage.ledger.note(id, params.resumeExternalId ? 'new_process' : 'cold_start')
    this.host.running.set(id, {
      model: info.model,
      effort: info.effort,
      verbosity: info.verbosity,
      serviceTier: info.serviceTier,
      permissionPreset: info.permissionPreset,
    })
    handle.applyRules?.(this.host.approvalRules.rulesFor(id, params.projectId))
    const early = this.host.record.unborn.get(id) ?? []
    this.host.record.unborn.delete(id)
    this.host.record.startingIn.delete(id)
    for (const e of early) this.host.onEvent(e)
    if (worktree && setupProblems.length) {
      this.host.onEvent({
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
      this.host.onEvent({ type: 'notice', sessionId: id, level: 'warning', from: 'Centralu', label: 'worktree setup', text: fallbackBase })
    }

    if (params.importHistory && params.resumeExternalId) {
      await this.host.externals.importHistory(info, adapter, params.resumeExternalId, params.cwd)
    }

    if (handle.externalId) {
      this.host.writeSession(info, { externalId: handle.externalId })
      this.host.store.sessions.upsertSession(info)
    }

    void this.host.listCommands(id).catch(() => {})

    if (params.handoff) {
      const { from, fromSessionId } = params.handoff
      let { note } = params.handoff
      const moved = fromSessionId
        ? [
            ...this.host.handoffChildren.moveChildren(fromSessionId, id, params.handoff.removesOriginal ? 'goes' : 'kept', params.handedOffBy?.(id)),
            ...this.host.handoffChildren.carriedApps(id),
          ]
        : []
      if (moved.length) {
        const movedBlock = this.host.sessionTexts.movedWork(moved)
        note = movedBlock + this.host.sessionTexts.shiftPartLines(note, movedBlock.split('\n').length - 1)
        try {
          if (fromSessionId && seat) this.host.writeHandoffNote(seat, fromSessionId, note)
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
      this.host.cardRests.turnAsked(id)
      handle.send(params.fromScript ? this.host.sessionTexts.scriptMessageFrame(params.fromScript.credential, params.initialPrompt) : params.initialPrompt)
    }
    return info
  }

  private async versionToStart(tool: ToolName): Promise<string | null> {
    await this.host.readyToStart(tool)
    return this.host.versionHint(tool)
  }

  private autoCompactFor(m: Readonly<SessionInfo>): Pick<CreateSessionOpts, 'autoCompactTokens'> {
    const tokens = this.host.context.ceilingOf(m)
    this.host.modelWindows.started(m.id, tokens === null ? null : (this.host.adapters.get(m.tool)?.windowCeilingFor?.(tokens) ?? null), false)
    if (m.context?.compactAt !== undefined) {
      const { compactAt: _before, ...rest } = m.context
      this.host.writeSession(m, { context: rest })
    }
    return tokens === null ? {} : { autoCompactTokens: tokens }
  }

  private launchOptions(
    m: SessionInfo,
    o: Pick<CreateSessionOpts, 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset' | 'resumeExternalId' | 'knownGoal'> & {
      tool: ToolName
      cwd: string
      noCodeIntelligence: boolean
      inheritsHandoff: boolean
      apps: SessionApps | undefined
    },
  ): CreateSessionOpts {
    const past = isAssistantKind(m.kind) ? this.host.assistantMemory(m.id) : ''
    return {
      sessionId: m.id,
      cwd: o.cwd,
      model: o.model,
      effort: o.effort,
      verbosity: o.verbosity,
      serviceTier: o.serviceTier,
      ...this.autoCompactFor(m),
      permissionPreset: o.permissionPreset,
      resumeExternalId: o.resumeExternalId,
      runningCost: this.host.launches.runningCostFor(m.id, !!o.resumeExternalId),
      ...(o.knownGoal ? { knownGoal: o.knownGoal } : {}),
      ...(m.agentVersion ? { agentVersion: m.agentVersion } : {}),
      ...this.host.settingFilesFor(m),
      ...(o.noCodeIntelligence ? { noCodeIntelligence: true } : {}),
      ...this.host.handoffNotes.handoffReadDirs(m, o.inheritsHandoff),
      centraluTools: this.host.tools.calls(m),
      systemPromptAppend: this.host.tools.roleText(m, {
        skills: () => this.host.assistantSkills(),
        past,
      }),
      centraluBridge: bridgeOf(this.host.endpoint?.(m.id)),
      hostAccess: hostAccessOf(this.host.endpoint?.(m.id)),
      apps: o.apps,
    }
  }

  private async startOver(m: Readonly<SessionInfo>, tool: ToolName): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean } | null> {
    if (m.importedFrom || this.host.store.messages.hasAgentRows(m.id)) return null
    if (this.host.leaving.has(m.id) || !this.host.meta.has(m.id) || m.tool !== tool) return null
    console.error(`[agent-host] ${m.id.slice(0, 8)} tool=${m.tool}: conversation ${m.externalId ?? '?'} is gone and the agent wrote nothing here, starting a new one`)
    this.host.writeSession(m, { externalId: null })
    this.host.store.sessions.upsertSession(m)
    this.host.store.settings.setAppSetting(freshStartKey(m.id), String(this.host.store.messages.loadMessages(m.id, 1)[0]?.seq ?? 0))
    return this.doResumeSession(m.id, true)
  }

  async doResumeSession(
    sessionId: string,
    startedOver = false,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }> {
    const m = this.host.openSession(sessionId)

    if (this.host.handles.has(sessionId)) return { session: m, resumed: true }

    const tool = m.tool
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noAdapter', tool: m.tool }) }
    if (!adapter.capabilities.resume) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noResume', tool: m.tool }) }
    const resumeId = m.externalId ?? m.importedFrom

    if (!resumeId) {
      const boundary = this.host.store.settings.wholeNumberSetting(freshStartKey(m.id)) ?? -1
      const newest = this.host.store.messages.loadMessages(m.id, 1)[0]
      if (newest && newest.seq > boundary) {
        return {
          session: m,
          resumed: false,
          reason: this.host.sessionTexts.wakeRefused({ why: 'lostId' }),
        }
      }
    }

    const project = m.projectId === null ? null : this.modules().projects.registry.projectRow(m.projectId)
    if (m.projectId !== null && !project) return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused({ why: 'noProject' }) }
    const cwd = this.host.cwdFor(m)

    if (resumeId) {
      const holder = this.host.externals.holderOf(resumeId, sessionId)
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
    const gone = await this.host.externals.externalGone(m, cwd)
    const tCheck = Date.now() - t0
    if (gone) {
      return { session: m, resumed: false, reason: externalMissingReason(this.host.toolLabel(m.tool), cwd) }
    }

    const agentVersion = await this.versionToStart(tool)
    const apps = this.host.apps.appsFor(m)
    const from = this.host.handleSink()
    const launched = {
      model: m.model,
      effort: m.effort,
      verbosity: m.verbosity,
      serviceTier: m.serviceTier,
      permissionPreset: m.permissionPreset,
    }
    this.host.writeSession(m, { agentVersion })
    try {
      const creating = startFit(
        adapter,
        this.launchOptions(m, {
          tool,
          cwd,
          model: launched.model ?? undefined,
          effort: launched.effort ?? undefined,
          verbosity: launched.verbosity ?? undefined,
          serviceTier: launched.serviceTier ?? undefined,
          permissionPreset: launched.permissionPreset,
          resumeExternalId: resumeId ?? undefined,
          ...(resumeId && m.goal ? { knownGoal: m.goal } : {}),
          noCodeIntelligence: this.host.launches.codeIntelligenceOffFor(sessionId),
          inheritsHandoff: this.host.store.handoffs.inheritsHandoff(sessionId),
          apps,
        }),
        from.sink,
        this.untrusted(m.projectId),
      )
      const tStartFrom = Date.now()
      const handle = await withTimeout(creating, 150_000, `Starting ${m.tool}`).catch((err) => {
        void creating.then((h) => (from.own(h), h.dispose())).catch(() => {})
        apps?.close()
        throw err
      })
      const tStart = Date.now() - tStartFrom
      from.own(handle)
      const leaving =
        this.host.leaving.get(sessionId) ??
        (!this.host.meta.has(sessionId) ? { why: 'deleted' as const }
        : m.tool !== tool ? { why: 'switched' as const }
        : this.host.lettingGo ? { why: 'quitting' as const }
        : null)
      if (leaving) {
        await handle.dispose().catch(() => {})
        return { session: m, resumed: false, reason: this.host.sessionTexts.wakeRefused(leaving) }
      }
      const taken = this.modules().preferences.adoptOpenedSettings(handle, m, launched, m.importedFrom != null)
      if (Object.keys(taken).length) {
        this.host.writeSession(m, taken)
        this.host.store.sessions.upsertSession(m)
        this.host.emit({ type: 'settings_changed', sessionId, model: m.model, effort: m.effort, verbosity: m.verbosity, serviceTier: m.serviceTier, by: 'tool' })
      }
      this.host.putHandle(sessionId, handle)
      this.host.launches.rememberToolPrefix(sessionId)
      this.host.launches.rememberLaunchSettings(m, cwd)
      this.host.restartPolicy.backgroundUnknown.delete(sessionId)
      this.host.launches.rememberBackgroundTasks(m)
      this.host.emit({ type: 'session_live', sessionId, live: true })
      if (agentVersion && m.agentVersion === agentVersion) this.host.emit({ type: 'agent_version', sessionId, version: agentVersion })
      this.modules().usage.ledger.note(sessionId, this.host.restartPolicy.restartReasons.get(sessionId) ?? 'new_process')
      this.host.restartPolicy.restartReasons.delete(sessionId)
      this.host.running.set(sessionId, launched)
      handle.applyRules?.(this.host.approvalRules.rulesFor(sessionId, m.projectId))
      if (handle.externalId && handle.externalId !== m.externalId) this.host.writeSession(m, { externalId: handle.externalId })
      if (this.host.restartPolicy.continuingTurns.has(sessionId)) {
        this.host.store.sessions.upsertSession(m)
        this.host.emit({ type: 'state_change', sessionId, state: m.state, reason: 'continued' })
      } else {
        this.host.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'resumed' })
      }
      void this.host.listCommands(sessionId).catch(() => {})

      let tCatchup = 0
      let added = 0
      if (project) {
        const tCatchupFrom = Date.now()
        const catchingUp = this.host.externals.syncImportedHistory(m, adapter)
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
    } catch (err) {
      this.host.modelWindows.forget(sessionId)
      const toldGone = err instanceof Error && Reflect.get(err, 'code') === 'conversation_gone'
      if (toldGone && !startedOver) {
        const again = await this.startOver(m, tool)
        if (again) return again
      }
      const gone = toldGone || (await withTimeout(this.host.externals.externalGone(m, cwd), GONE_CHECK_MS, 'Checking the tool').catch(() => false))
      if (gone) {
        return { session: m, resumed: false, reason: externalMissingReason(this.host.toolLabel(m.tool), cwd) }
      }
      const locked = (err as { code?: string }).code === 'conversation_locked'
      return { session: m, resumed: false, reason: errorMessage(err), lockedElsewhere: locked || undefined }
    }
  }
}

function startFit(adapter: AgentAdapter, opts: CreateSessionOpts, sink: EventSink, untrusted: string | null): Promise<SessionHandle> {
  if (untrusted) return Promise.reject(rpcError(untrusted, 'refused', { retryable: false }))
  const reason = launchRefusal(adapter.capabilities, adapter.descriptor.label, { projectTrusted: opts.projectTrusted, noSettingFiles: opts.noSettingFiles })
  return reason ? Promise.reject(unfitError(reason)) : adapter.createSession(opts, sink)
}

const GONE_CHECK_MS = 15_000

function bridgeOf(e: { url: string; token: string } | null | undefined): { url: string; token: string } | undefined {
  return e ? { url: e.url, token: e.token } : undefined
}

function hostAccessOf(e: { url: string; credential?: string } | null | undefined): { url: string; credential: string } | undefined {
  return e?.credential ? { url: e.url, credential: e.credential } : undefined
}
