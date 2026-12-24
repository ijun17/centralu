import type { HostTenure, RestartPolicy, SessionAppWiring, SessionProcesses, SessionStarts, TurnContinue, TurnInputs } from './port.js'
import { withHookText, type HookGiven } from './hooks.js'
import { TurnHooks, type TurnHooksHost } from './turn-hooks.js'
import type { SessionAccess } from './session-access.js'
import type { LaunchRecords } from './launch-records.js'
import type { ToolQueries } from './tool-queries.js'
import type { AgentTools } from './ports.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { SessionChildren } from './children/port.js'
import { relative, resolve, sep } from 'node:path'
import type { SessionRecord } from './session-record.js'
import type { SessionCards } from './cards/port.js'
import type { Attachment, Interruption, NormalizedEvent, SessionInfo, TurnBy, TurnWho } from '@cc/protocol'
import { TurnStarts, type InputSource } from './turn-starts.js'
import { CONTINUE_WORDS, applyBackgroundTasks, applySessionState, nextContext, nextStateFor, type LiveStateFields } from '@cc/protocol'
import type { SessionHandle } from '../adapters/contract.js'
import { centraluInputId } from '../adapters/input-receipts.js'
import { gitHeadSha } from '../dev-services/git.js'
import { looksLikeGitCommit, parseCommitSha } from '../dev-services/git-attrib.js'
import { canonicalPath } from '../dev-services/path-guard.js'
import { realOs } from '../os/real.js'
import { inTurn } from '../idle.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { MailInput } from '../mail/port.js'
import { stopOf } from './interruptions.js'
import type { AppMessageSource, AppViewPlace, SessionTexts } from './session-texts.js'
import { truncate } from './external-conversations.js'
import type { InterruptionWatch } from './interruption-watch.js'
import type { SessionContext } from './context/port.js'
import { notice as noticeHead } from '../kernel/notice.js'
import type { SessionsModules } from './other-modules.js'

const QUIET = { origin: { kind: 'channel', server: 'centralu' }, quiet: true } as const

export type SessionEventsHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'starting' | 'store' | 'writeSession'> & Pick<SessionTable, 'requireHandle'> & { readonly sessionTexts: SessionTexts } & TurnHooksHost

export type SessionEventsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor' | 'notBeingRemoved' | 'openSession'>
  readonly apps: Pick<SessionAppWiring, 'lateTexts' | 'rootAppsNotice' | 'startTexts'>
  readonly cards: Pick<SessionCards, 'cardRests' | 'hostCards'>
  readonly children: Pick<SessionChildren, 'children'>
  readonly context: Pick<SessionContext, 'contextMeter' | 'modelWindows' | 'observe' | 'selfCompaction'>
  readonly inputs: Pick<TurnInputs, 'turnObservers'>
  readonly interruptions: Pick<InterruptionWatch, 'trackInterruption'>
  readonly launches: Pick<LaunchRecords, 'rememberBackgroundTasks'>
  readonly processes: Pick<SessionProcesses, 'processesClosing' | 'resumeSession' | 'resuming' | 'running'>
  readonly record: Pick<SessionRecord, 'closeStream' | 'persistMessage' | 'recordSubagentStep' | 'recordToolSettings'>
  readonly restartPolicy: Pick<RestartPolicy, 'applyDeferredRestart' | 'backgroundUnknown' | 'continuingTurns' | 'deferredRestarts' | 'endingSaid' | 'trustRestartNotice'>
  readonly starts: Pick<SessionStarts, 'startsFresh'>
  readonly tenure: Pick<HostTenure, 'refuseWhileLettingGo'>
  readonly toolQueries: Pick<ToolQueries, 'usageFor'>
  readonly tools: Pick<AgentTools, 'directs'>
  readonly turnContinue: Pick<TurnContinue, 'armAfter' | 'hold' | 'lost' | 'observe' | 'personContinues' | 'supersede'>
}

type MessageSaid = Pick<Extract<NormalizedEvent, { type: 'user_message' }>, 'text' | 'from' | 'fromApp' | 'fromScript' | 'attachments'>

type TurnStarter = ReturnType<SessionChildren['children']['turnEnded']>

type Applied = { seq: number | null; endedTurn: boolean; interruptionBefore?: Interruption | null; by?: TurnBy | null }

const NOT_APPLIED: Applied = { seq: null, endedTurn: false }

type TurnEnd = { processWent: boolean; taken?: readonly string[] | null; ownTurn: boolean }

const CLOSES_ON_SCREEN: ReadonlySet<NormalizedEvent['type']> = new Set(['approval_resolved', 'question_resolved', 'tool_result'])

const processGone = (e: NormalizedEvent): boolean => e.type === 'error' && (e.error.code === 'adapter_crashed' || e.error.code === 'conversation_locked')

export class SessionEvents {
  readonly turnStarts = new TurnStarts()

  constructor(
    private readonly host: SessionEventsHost,
    private readonly own: () => SessionEventsOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'usage'>,
  ) {
    this.turnHooks = new TurnHooks(host)
  }

  readonly turnHooks: TurnHooks

  onEvent(raw: NormalizedEvent, from: SessionHandle | null = null): void {
    const e = this.admit(raw, from)
    if (e === null) return
    if (e.type === 'state_change' && e.state === 'working') {
      const started = this.host.handles.get(e.sessionId)?.turnStartInputs?.()
      if (Array.isArray(started)) this.turnStarts.opened(e.sessionId, started, this.host.meta.get(e.sessionId)?.turnBy ?? null)
    }
    const applied = e.sessionId ? this.applyToSession(e, e.sessionId, from) : NOT_APPLIED
    const end = this.readTurnEnd(e, applied.endedTurn)
    if (!end.ownTurn && e.sessionId) for (const observer of this.own().inputs.turnObservers.get(e.sessionId) ?? []) observer.onEvent(e)
    const owned = applied.endedTurn && e.sessionId ? this.own().children.children.turnEnded(e.sessionId) : undefined
    if (end.ownTurn && e.sessionId) this.ownTurnEnded(e.sessionId, owned)
    const nowInterrupted = e.sessionId ? this.host.meta.get(e.sessionId)?.interruption ?? null : null
    if (e.sessionId && applied.interruptionBefore !== undefined && nowInterrupted !== applied.interruptionBefore) {
      this.host.emit({ type: 'interruption', sessionId: e.sessionId, interruption: nowInterrupted })
    }
    this.host.emit(this.said(e, applied, applied.by ? { ...owned, by: applied.by } : owned))
    this.closeIntoRest(e)
    if (applied.endedTurn && e.sessionId) this.answerTurnEnd(e, e.sessionId, end, nowInterrupted)
    if (e.sessionId) this.afterEvent(e, e.sessionId, applied.endedTurn)
  }

  private admit(raw: NormalizedEvent, from: SessionHandle | null): NormalizedEvent | null {
    let e = raw.type === 'files_touched' ? this.projectRelative(raw) : raw
    if (from && e.type === 'background_tasks' && this.host.handles.get(e.sessionId) !== from) return this.setAsideTasks(e)
    if (from && e.sessionId && this.host.handles.get(e.sessionId) !== from && !CLOSES_ON_SCREEN.has(e.type)) return null
    if (e.type === 'error') e = this.own().turnContinue.hold(e)
    if (e.sessionId) this.own().turnContinue.observe(e)
    const start = e.sessionId ? this.host.starting.get(e.sessionId) : undefined
    if (start) {
      start.early.push(e)
      return null
    }
    if (e.type === 'subagent_event') {
      this.own().record.recordSubagentStep(e)
      return null
    }
    if (e.type === 'context_update' && this.own().context.contextMeter.stale(e)) {
      this.own().context.observe(e, false)
      return null
    }
    if (e.type === 'context_update' && e.exactness !== 'estimate') e = this.shareOf(e)
    if (e.type === 'settings_changed' && e.by === 'tool') {
      this.own().record.recordToolSettings(e)
      return null
    }
    if (this.own().restartPolicy.endingSaid(e)) return null
    if (e.type === 'notice' && e.oncePerSession && e.sessionId && this.host.store.handoffs.hasNotice(e.sessionId, e.text)) return null
    return e
  }

  private setAsideTasks(e: Extract<NormalizedEvent, { type: 'background_tasks' }>): null {
    const m = this.host.meta.get(e.sessionId)
    if (m && e.ended?.length) this.onEvent({ ...e, live: m.backgroundTasks.filter((t) => t.status === 'running') })
    return null
  }

  private applyToSession(e: NormalizedEvent, id: string, from: SessionHandle | null): Applied {
    const m = this.host.meta.get(id)
    const applied = m ? this.noteOnSession(e, m) : NOT_APPLIED
    if (e.type === 'session_live' && !e.live && e.reason === 'asleep' && from && this.host.handles.get(id) === from) this.asleep(id, from)
    const dead = processGone(e) ? this.host.handles.get(id) : undefined
    if (dead) {
      this.retire(id, dead)
      this.host.emit({ type: 'session_live', sessionId: id, live: false, reason: 'crashed' })
    }
    return applied
  }

  private noteOnSession(e: NormalizedEvent, m: Readonly<SessionInfo>): Applied {
    const handle = this.host.handles.get(m.id)
    if (handle?.externalId && m.externalId !== handle.externalId) this.host.writeSession(m, { externalId: handle.externalId })
    const wasBusy = inTurn(m.state)
    const turnEnds = () => wasBusy && !inTurn(m.state)
    const before = m.state
    this.applyStateHint(e, m)
    this.own().cards.cardRests.note(e, m.id, before)
    const interruptionBefore = m.interruption ?? null
    this.own().interruptions.trackInterruption(e, m, turnEnds())
    this.own().turnContinue.armAfter(e, m, turnEnds())
    if (this.own().restartPolicy.backgroundUnknown.has(m.id)) this.own().restartPolicy.backgroundUnknown.set(m.id, Date.now())
    if (!wasBusy && inTurn(m.state)) {
      this.own().context.selfCompaction.stepOpens(m.id)
      this.modules().mail.view.mailRuns(m.id)
    }
    const endedTurn = turnEnds()
    const by = endedTurn ? this.turnStarts.ended(m.id, handle?.turnInputs?.()) : undefined
    if (by !== undefined) this.host.writeSession(m, { turnBy: by })
    const seq = this.own().record.persistMessage(e, m)
    if (e.type === 'tool_call' || e.type === 'tool_result') this.observeCommit(e, m)
    this.host.store.sessions.upsertSession(m)
    return { seq, endedTurn, interruptionBefore, by }
  }

  private asleep(sessionId: string, from: SessionHandle): void {
    this.retire(sessionId, from)
    const m = this.host.meta.get(sessionId)
    const hostCard = !!m?.pendingApproval && this.own().cards.hostCards.isHostAsk(m.pendingApproval.requestId)
    if (m && inTurn(m.state) && !hostCard) this.onEvent({ type: 'state_change', sessionId, state: 'waiting_input' })
  }

  private retire(sessionId: string, handle: SessionHandle): void {
    void handle.dispose().catch(() => {})
    this.host.dropHandle(sessionId)
    this.own().processes.running.delete(sessionId)
    this.own().restartPolicy.trustRestartNotice.delete(sessionId)
  }

  private readTurnEnd(e: NormalizedEvent, endedTurn: boolean): TurnEnd {
    const processWent = processGone(e)
    const taken = endedTurn && e.sessionId ? this.host.handles.get(e.sessionId)?.turnInputs?.() : undefined
    const ownTurn = e.type === 'turn_complete' && Array.isArray(taken) && taken.length === 0 && (this.host.handles.get(e.sessionId)?.queuedInputs?.() ?? 0) > 0
    return { processWent, taken, ownTurn }
  }

  private noteInput(sessionId: string, inputId: string, source: InputSource): void {
    this.turnStarts.noted(inputId, source)
    const merges = this.host.handles.get(sessionId)?.turnInputs === undefined
    if (source === 'person' && merges && inTurn(this.host.meta.get(sessionId)?.state ?? 'idle')) this.turnStarts.joinedByPerson(sessionId)
  }

  private ownTurnEnded(sessionId: string, owned: TurnStarter | undefined): void {
    console.error(`[agent-host] ${sessionId.slice(0, 8)}: its tool ended a turn of its own while an input waits to run: not the work's end (#2318)`)
    if (owned?.cut) this.own().children.children.noteContinuedCut(sessionId)
  }

  private said(e: NormalizedEvent, applied: Applied, owned: TurnWho | undefined): NormalizedEvent {
    const turnBy = e.sessionId && applied.endedTurn && this.own().context.selfCompaction.compactTurn(e.sessionId) ? { ...owned, compaction: true as const } : owned
    const endsTurn = e.type === 'turn_complete' || e.type === 'state_change' || e.type === 'error' || e.type === 'limit_reached'
    const turnSaid = turnBy && Object.keys(turnBy).length > 0 && endsTurn ? { ...e, turn: turnBy } : e
    return applied.seq != null ? ({ ...turnSaid, seq: applied.seq } as NormalizedEvent) : turnSaid
  }

  private answerTurnEnd(e: NormalizedEvent, id: string, end: TurnEnd, nowInterrupted: Interruption | null): void {
    if (end.ownTurn || this.own().context.selfCompaction.compactTurn(id) || this.own().restartPolicy.continuingTurns.has(id)) return
    const stopWhy = stopOf(e, nowInterrupted)
    if (stopWhy) this.modules().mail.view.mailStopped(id, stopWhy, e.type === 'error' ? e.error.message : undefined)
  }

  private afterEvent(e: NormalizedEvent, id: string, endedTurn: boolean): void {
    const cardClosed = e.type === 'question_resolved' || e.type === 'approval_resolved'
    if (e.type === 'approval_resolved') this.own().cards.hostCards.raiseHostAsks(id)
    if (endedTurn) this.turnEndSettles(id)
    if (endedTurn) this.modules().mail.view.mailTurnEnded(id)
    this.own().context.observe(e, endedTurn)
    const meta = this.host.meta.get(id)
    const estimate = meta ? this.own().context.contextMeter.observe(e, meta, this.host.adapters.get(meta.tool)?.contextAtRequest === true) : null
    if (estimate) this.onEvent(estimate)
    if (endedTurn || cardClosed || e.type === 'state_change') this.modules().mail.view.mailPoke(id)
    if (cardClosed || e.type === 'background_tasks') this.own().restartPolicy.applyDeferredRestart(id)
  }

  private turnEndSettles(id: string): void {
    if (this.host.meta.get(id)?.state !== 'error') this.own().cards.hostCards.raiseHostAsks(id)
    this.forgetCommits(id)
    this.own().restartPolicy.applyDeferredRestart(id)
  }

  private shareOf(e: Extract<NormalizedEvent, { type: 'context_update' }>): NormalizedEvent {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return e
    this.own().context.modelWindows.note(m, e.window, e.model)
    const { window, capped } = this.own().context.modelWindows.shareWindow(m, e.window)
    const { compactAt: said, ...rest } = e
    const compactAt = said !== undefined && said > 0 && said < window ? said : null
    return { ...rest, window, ...(capped ? { capped: true } : {}), ...(compactAt !== null ? { compactAt } : {}) }
  }

  applyStateHint(e: NormalizedEvent, m: Readonly<SessionInfo>): void {
    const live: LiveStateFields = { state: m.state, waitingSince: m.waitingSince, pendingApproval: m.pendingApproval, pendingQuestions: m.pendingQuestions, activity: m.activity, limit: m.limit, lastError: m.lastError }
    if (applySessionState(live, e, Date.now()).illegal) console.warn(`[agent-host] ignored ${e.type} for ${m.id.slice(0, 8)}: ${m.state} cannot go to ${nextStateFor(e)}`)
    this.host.writeSession(m, live)
    this.trackLiveFacts(e, m)
  }

  private closeIntoRest(e: NormalizedEvent): void {
    const m = e.sessionId ? this.host.meta.get(e.sessionId) : undefined
    const rest = m ? this.own().cards.cardRests.restAfter(e, m) : null
    if (!m || rest === null) return
    this.settleState(m, { type: 'state_change', sessionId: m.id, state: rest })
  }

  settleState(m: Readonly<SessionInfo>, change: Extract<NormalizedEvent, { type: 'state_change' }>): void {
    this.own().cards.cardRests.forget(m.id)
    this.applyStateHint(change, m)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
    this.own().cards.hostCards.raiseHostAsks(m.id)
    this.modules().mail.view.mailPoke(m.id)
  }

  private trackLiveFacts(e: NormalizedEvent, m: Readonly<SessionInfo>): void {
    switch (e.type) {
      case 'usage_update': {
        this.host.writeSession(m, { usage: e.tokens })
        const counted = e.request && this.modules().usage.ledger.record(m.tool, m.id, e.request, undefined, m.model)
        if (e.request && counted) this.modules().usage.recorder.request({ sessionId: m.id, projectId: m.projectId, tool: m.tool, model: m.model ?? undefined }, e.request, counted)
        break
      }
      case 'turn_complete':
        this.modules().usage.recorder.turnEnded(m.tool, (tool) => this.own().toolQueries.usageFor(tool))
        break
      case 'context_update':
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        break
      case 'conversation_reset':
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        this.modules().usage.ledger.note(m.id, 'compaction')
        break
      case 'compaction':
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        this.modules().usage.ledger.note(m.id, 'compaction')
        break
      case 'goal':
        this.host.writeSession(m, { goal: e.goal })
        break
      case 'background_tasks':
        this.host.writeSession(m, { backgroundTasks: applyBackgroundTasks(m.backgroundTasks, e) })
        if (e.snapshot) this.own().restartPolicy.backgroundUnknown.delete(m.id)
        if (!this.own().restartPolicy.backgroundUnknown.has(m.id)) this.own().launches.rememberBackgroundTasks(m)
        break
      case 'agent_version':
        this.host.writeSession(m, { agentVersion: e.version })
        break
    }
  }

  private pendingCommits = new Map<string, string>()

  forgetCommits(sessionId: string): void {
    for (const [callId, sid] of this.pendingCommits) if (sid === sessionId) this.pendingCommits.delete(callId)
  }

  observeCommit(e: Extract<NormalizedEvent, { type: 'tool_call' | 'tool_result' }>, m: SessionInfo): void {
    if (e.type === 'tool_call') {
      if (!e.summary.centralu && looksLikeGitCommit(e.summary.title)) this.pendingCommits.set(e.callId, m.id)
      return
    }
    const sid = this.pendingCommits.get(e.callId)
    if (!sid) return
    this.pendingCommits.delete(e.callId)
    const projectId = m.projectId
    if (!e.ok || !projectId) return
    const sha = parseCommitSha(e.summary)
    if (sha) {
      this.host.store.sessions.recordCommit(projectId, sha, sid)
      return
    }
    void gitHeadSha(this.modules().projects.registry.cwdOf(projectId))
      .then((head) => head && this.host.store.sessions.recordCommit(projectId, head, sid))
      .catch(() => {})
  }

  async deliver(...args: Parameters<SessionEvents['deliverNow']>): Promise<void> {
    const [sessionId, text, , from, relayed, fromApp] = args
    if (text === CONTINUE_WORDS && !from && !relayed && !fromApp) this.own().turnContinue.personContinues(sessionId)
    const held = this.own().turnContinue.supersede(sessionId)
    try {
      await this.deliverNow(...args)
    } catch (e) {
      if (held !== null) this.own().turnContinue.lost(sessionId, held)
      throw e
    }
  }

  async deliverNow(
    sessionId: string,
    text: string,
    attachments: Attachment[] | undefined,
    from: { sessionId: string; name: string } | undefined,
    relayed: boolean,
    fromApp?: AppMessageSource,
    fromAppVia: AppViewPlace = 'inline',
    sendInput?: (handle: SessionHandle, text: string, inputId?: string) => void,
    stillAllowed?: () => string | null,
    relayedText?: string,
    fromPerson = false,
    fromScript?: { credential: string },
  ): Promise<void> {
    const allowed = () => {
      const refused = stillAllowed?.()
      if (refused) throw rpcError(refused)
    }
    const asked = this.turnHooks.added(sessionId, fromApp ? 'miniapp' : fromScript ? 'script' : from ? 'mail' : 'person', text, () => rpcError('Stopped before it was sent.'))
    const added = asked ? await asked : ''
    await this.awake(sessionId, allowed, (m, h) => {
      const inputId = centraluInputId()
      this.noteInput(sessionId, inputId, 'person')
      if (m.autoNamed && m.name === 'New session' && !fromApp && !from && !fromScript) {
        this.host.writeSession(m, { name: truncate(text) })
        this.host.emit({ type: 'session_title', sessionId, title: m.name, auto: true })
      }
      this.keepMessage(
        m,
        { text, ...(from ? { from } : {}), ...(fromApp ? { fromApp } : {}), ...(fromScript ? { fromScript } : {}), ...(attachments?.length ? { attachments } : {}) },
        { ...(fromPerson ? { byPerson: true } : {}), inputId, ...(relayed ? { relayed: true } : {}) },
      )
      const adapterText =
        fromApp ? this.host.sessionTexts.appMessageFrame(fromApp, text, fromAppVia)
        : fromScript ? this.host.sessionTexts.scriptMessageFrame(fromScript.credential, text)
        : relayed && from && relayedText !== undefined ? relayedText
        : from && (relayed || (this.own().tools.directs(sessionId) && !this.own().tools.directs(from.sessionId) && !this.modules().mail.isHubSender(from.sessionId)))
          ? this.host.sessionTexts.sessionMessage(from)
          : null
      const files = adapterText === null && attachments?.length ? attachments : undefined
      const toAgent = files ? { attachments: files } : {}
      const { input, told } = this.withNotices(sessionId, adapterText ?? text)
      const joined = withHookText(input, added)
      const apart = added !== '' && this.host.adapters.get(m.tool)?.quietInput === true
      this.own().cards.cardRests.turnAsked(sessionId)
      if (sendInput) sendInput(h, joined, inputId)
      else if (fromPerson && !told && (apart || !added)) h.send(input, { origin: { kind: 'human' }, id: inputId, ...(apart ? { ahead: added } : {}), ...toAgent })
      else h.send(joined, { id: inputId, ...toAgent })
      this.own().apps.lateTexts.hadInput(sessionId)
    })
  }

  private async awake<T>(sessionId: string, check: () => void, handOver: (m: SessionInfo, h: SessionHandle) => T | Promise<T>): Promise<T> {
    this.own().restartPolicy.applyDeferredRestart(sessionId)
    await this.onceReplaced(sessionId, () => {})
    const m = this.own().access.openSession(sessionId)
    if (!this.host.handles.has(sessionId)) {
      const r = await this.own().processes.resumeSession(sessionId)
      if (!r.resumed) throw rpcError(`Could not resume the conversation: ${r.reason ?? 'unknown reason'}`, 'session_not_found')
      this.own().restartPolicy.applyDeferredRestart(sessionId)
    }
    return this.onceReplaced(sessionId, () => {
      check()
      this.own().tenure.refuseWhileLettingGo()
      this.own().access.notBeingRemoved(sessionId)
      const h = this.host.requireHandle(sessionId)
      this.own().record.closeStream(sessionId)
      return handOver(m, h)
    })
  }

  private async onceReplaced<T>(sessionId: string, next: () => T | Promise<T>): Promise<T> {
    for (let going = this.replacing(sessionId); going; going = this.replacing(sessionId)) await going
    return next()
  }

  private replacing(sessionId: string): Promise<unknown> | undefined {
    const restarting = this.own().restartPolicy.deferredRestarts.get(sessionId)
    if (restarting) return restarting
    const between = this.own().processes.resuming.has(sessionId) || this.own().processes.processesClosing.has(sessionId)
    return between && this.host.handles.has(sessionId) ? this.own().processes.resumeSession(sessionId) : undefined
  }

  private keepMessage(m: Readonly<SessionInfo>, said: MessageSaid, keptOnly: object = {}): void {
    const seq = this.host.store.messages.nextSeq(m.id)
    this.host.store.messages.appendMessages([{ sessionId: m.id, seq, role: 'user', kind: 'text', payload: { ...said, ...keptOnly }, ts: Date.now() }])
    this.host.writeSession(m, { lastSeq: seq, lastReadSeq: seq })
    this.host.store.sessions.upsertSession(m)
    this.host.emit({ type: 'user_message', sessionId: m.id, seq, ...said })
  }

  async sendFirst(sessionId: string, source: HookGiven['turn.start']['source'], said: MessageSaid, toAgent: string): Promise<void> {
    let stopped = false
    let kept = false
    const asked = this.turnHooks.added(sessionId, source, said.text, () => {
      stopped = true
      return rpcError('Stopped before it was sent.')
    })
    try {
      const added = asked ? await asked : ''
      await this.awake(sessionId, () => {}, (m, h) => {
        this.keepMessage(m, said)
        kept = true
        this.own().cards.cardRests.turnAsked(sessionId)
        h.send(withHookText(toAgent, added))
        this.own().apps.lateTexts.hadInput(sessionId)
      })
    } catch (e) {
      const m = this.host.meta.get(sessionId)
      if (m && !kept) {
        this.keepMessage(m, said)
        if (!m.externalId) this.own().starts.startsFresh(sessionId)
        this.onEvent({ type: 'notice', sessionId, level: 'warning', from: 'Centralu', text: 'The first message was not sent: it was stopped before it went to the agent. Send it again to go on.' })
      }
      if (!stopped) throw e
    }
  }

  async deliverMail(
    sessionId: string,
    input: { text: string; quiet: boolean; line: string; label?: string; audience?: 'you' | 'centralu'; skipLine?: () => boolean; id?: string; listed?: MailInput['listed']; taken?: MailInput['taken']; by?: MailInput['by'] },
    gate: { leaving(): boolean; atRest(): boolean } = { leaving: () => false, atRest: () => true },
    late?: (e: Error) => void,
  ): Promise<void> {
    const clear = () => {
      if (gate.leaving()) throw rpcError('Centralu is restarting: the mail waits for the next host')
      if (!gate.atRest()) throw new (this.modules().mail.MailNotAtRest)()
    }
    if (input.quiet) {
      await this.onceReplaced(sessionId, () => {
        this.own().access.openSession(sessionId)
        const handle = this.host.handles.get(sessionId)
        if (!handle) throw rpcError('The session is not running: quiet mail waits for its next wake')
        clear()
        handle.send(input.text, QUIET)
      })
    } else {
      const asked = this.turnHooks.added(sessionId, input.by ? 'mail' : 'centralu', input.text, () => new (this.modules().mail.MailNotAtRest)())
      const added = asked ? await asked : ''
      await this.awake(sessionId, clear, (_, handle) => {
        this.own().cards.cardRests.turnAsked(sessionId)
        const id = input.id ?? centraluInputId()
        this.noteInput(sessionId, id, input.by ?? 'centralu')
        const taken = this.modules().mail.takeInput(handle, this.withNotices(sessionId, withHookText(input.text, added)).input, { ...(late ? { late } : {}), id, ...(input.taken ? { taken: input.taken } : {}) })
        this.own().apps.lateTexts.hadInput(sessionId)
        return taken
      })
    }
    if (input.skipLine?.()) return
    const { line, mail } = input.listed ? this.modules().mail.mailLine(input.listed) : { line: input.line, mail: [] }
    if (line) this.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: input.label ?? 'mail', ...(input.audience ? { audience: input.audience } : {}), text: line, ...(mail.length ? { mail } : {}) })
  }

  private withNotices(sessionId: string, text: string): { input: string; told: boolean } {
    const rootApps = this.own().apps.rootAppsNotice(sessionId)
    const notices = [...(rootApps ? [rootApps] : []), ...this.own().apps.startTexts.takeOff(sessionId)].map(noticeHead)
    const held = this.host.handles.get(sessionId)?.nudge ? [] : this.own().context.selfCompaction.takeHeld(sessionId)
    return { input: [...notices, ...held, text].join('\n\n'), told: notices.length + held.length > 0 }
  }

  sendCompact(sessionId: string, text: string): void {
    const handle = this.host.handles.get(sessionId)
    if (!handle) throw rpcError('The session is not running')
    this.own().record.closeStream(sessionId)
    this.own().cards.cardRests.turnAsked(sessionId)
    handle.send(text, { compact: true })
  }

  private projectRelative(e: Extract<NormalizedEvent, { type: 'files_touched' }>): NormalizedEvent {
    const m = this.host.meta.get(e.sessionId)
    let root: string
    try {
      if (!m?.projectId) return { ...e, paths: [] }
      root = this.modules().projects.registry.cwdOf(m.projectId)
    } catch {
      return { ...e, paths: [] }
    }
    const base = this.own().access.cwdFor(m)
    const rootReal = canonicalPath(root)
    const paths = new Set<string>()
    for (const p of e.paths) {
      const target = canonicalPath(resolve(base, p))
      const rel = relative(rootReal, target)
      if (!rel || !realOs().paths.inside(rootReal, target)) continue
      paths.add(rel.replaceAll(sep, '/'))
    }
    return { ...e, paths: [...paths] }
  }
}
