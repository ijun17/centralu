import type { HostTenure, RestartPolicy, SessionAppWiring, SessionProcesses, TurnContinue, TurnInputs } from './port.js'
import { hookSession, hookText, withHookText, type HookGiven, type HookPort } from './hooks.js'
import { SessionLine } from './session-line.js'
import type { SessionAccess } from './session-access.js'
import type { ToolQueries } from './tool-queries.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { SessionChildren } from './children/port.js'
import { relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { SessionRecord } from './session-record.js'
import type { SessionCards } from './cards/port.js'
import type { BackgroundTask, Interruption, NormalizedEvent, SessionInfo, SessionState, TurnBy, TurnWho } from '@cc/protocol'
import { TurnStarts, type InputSource } from './turn-starts.js'
import { Attachment, CONTINUE_WORDS, applyBackgroundTasks, applySessionState, cardOrTurn, closesCard, needsAnswer, nextContext, nextStateFor, opensCard, statesTurn, streamRowKind, transition, type LiveStateFields, newInputId } from '@cc/protocol'
import { withAttachmentPaths, type SessionHandle } from '../adapters/contract.js'
import { isCommand } from '../adapters/session-kit.js'
import { toolResultEvent } from '../adapters/tool-result.js'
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

const PersonsRow = z.object({ text: z.string(), byPerson: z.literal(true), attachments: z.array(Attachment).optional() })

export type SessionEventsHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'saveIfChanged' | 'starting' | 'store' | 'writeSession'> & Pick<SessionTable, 'requireHandle'> & { readonly sessionTexts: SessionTexts; readonly hook: HookPort }

export type SessionEventsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor' | 'openSession'>
  readonly apps: Pick<SessionAppWiring, 'lateTexts' | 'rootAppsNotice' | 'startTexts'>
  readonly cards: Pick<SessionCards, 'hostCards'>
  readonly children: Pick<SessionChildren, 'children'>
  readonly context: Pick<SessionContext, 'contextMeter' | 'modelWindows' | 'observe' | 'selfCompaction'>
  readonly inputs: Pick<TurnInputs, 'turnObservers'>
  readonly interruptions: Pick<InterruptionWatch, 'trackInterruption'>
  readonly processes: Pick<SessionProcesses, 'processesClosing' | 'resumeSession' | 'resuming' | 'running'>
  readonly record: Pick<SessionRecord, 'closeStream' | 'persistMessage' | 'recordSubagentStep' | 'recordToolSettings' | 'streams'>
  readonly restartPolicy: Pick<RestartPolicy, 'applyDeferredRestart' | 'continuingTurns' | 'deferredRestarts' | 'endingSaid' | 'trustRestartNotice'>
  readonly tenure: Pick<HostTenure, 'refuseWhileLettingGo'>
  readonly toolQueries: Pick<ToolQueries, 'usageFor'>
  readonly turnContinue: Pick<TurnContinue, 'armAfter' | 'cutTurnWaits' | 'hold' | 'lost' | 'observe' | 'personContinues' | 'supersede'>
}

export const ASK_WINDOW_MS = 60_000

export type InputGiven = {
  attachments?: Attachment[]
  fromApp?: AppMessageSource
  fromAppVia?: AppViewPlace
  fromPerson?: boolean
  fromScript?: { credential: string }
  inputId?: string
}

type TurnStarter = ReturnType<SessionChildren['children']['turnEnded']>

type Applied = { seq: number | null; storedTextLength?: number | undefined; endedTurn: boolean; rest?: SessionState | undefined; interruptionBefore?: Interruption | null; by?: TurnBy | null }

const NOT_APPLIED: Applied = { seq: null, endedTurn: false }

type TurnEnd = { ownTurn: boolean }

const CLOSES_ON_SCREEN: ReadonlySet<NormalizedEvent['type']> = new Set(['approval_resolved', 'question_resolved', 'tool_result'])

const processGone = (e: NormalizedEvent): boolean => e.type === 'error' && (e.error.code === 'adapter_crashed' || e.error.code === 'conversation_locked')

export class SessionEvents {
  readonly turnStarts = new TurnStarts((id, row) => this.wordsIn(id, row), (e) => this.onEvent(e))

  constructor(
    private readonly host: SessionEventsHost,
    private readonly own: () => SessionEventsOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'usage'>,
  ) {}

  readonly line = new SessionLine()

  onEvent(raw: NormalizedEvent, from: SessionHandle | null = null): void {
    const e = this.admit(raw, from)
    if (e === null) return
    if (this.opensAskedTurn(e)) this.onEvent({ type: 'state_change', sessionId: e.sessionId, state: 'working' })
    this.endsCalls(e)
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
    if (applied.rest && e.sessionId) this.host.emit({ type: 'state_change', sessionId: e.sessionId, state: applied.rest })
    if (applied.endedTurn && e.sessionId) this.answerTurnEnd(e, e.sessionId, end, nowInterrupted)
    if (e.sessionId) this.afterEvent(e, e.sessionId, applied.endedTurn)
  }

  private admit(raw: NormalizedEvent, from: SessionHandle | null): NormalizedEvent | null {
    let e = raw.type === 'files_touched' ? this.projectRelative(raw) : raw
    if (from && e.type === 'background_tasks' && this.host.handles.get(e.sessionId) !== from) return this.setAsideTasks(e)
    if (from && e.sessionId && this.host.handles.get(e.sessionId) !== from && !CLOSES_ON_SCREEN.has(e.type)) return null
    if (from && opensCard(e) && this.own().processes.processesClosing.has(from.sessionId)) return null
    if (e.type === 'error') e = this.own().turnContinue.hold(e)
    if (e.sessionId) this.own().turnContinue.observe(e)
    const start = e.sessionId ? this.host.starting.get(e.sessionId) : undefined
    if (start) {
      start.early.push(e)
      return null
    }
    if (this.own().cards.hostCards.queued(e)) return null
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
      this.forgetProcess(id)
      this.host.emit({ type: 'session_live', sessionId: id, live: false, reason: 'crashed' })
    }
    return applied
  }

  private noteOnSession(e: NormalizedEvent, m: Readonly<SessionInfo>): Applied {
    const handle = this.host.handles.get(m.id)
    if (handle?.externalId && m.externalId !== handle.externalId) this.host.writeSession(m, { externalId: handle.externalId })
    const wasBusy = inTurn(m.state)
    const answered = needsAnswer(m) && closesCard(e) && !this.own().cards.hostCards.waiting.some((w) => w.sessionId === m.id)
    const turnEnds = () => wasBusy && !inTurn(m.state)
    this.applyStateHint(e, m)
    const interruptionBefore = m.interruption ?? null
    this.own().interruptions.trackInterruption(e, m, turnEnds())
    this.own().turnContinue.armAfter(e, m, turnEnds())
    if (!wasBusy && inTurn(m.state)) {
      this.modules().mail.view.mailRuns(m.id)
    }
    const endedTurn = turnEnds()
    const by = endedTurn ? this.turnStarts.ended(m.id, handle?.turnInputs?.()) : undefined
    if (by !== undefined) this.host.writeSession(m, { turnBy: by })
    if (handle && processGone(e)) this.settleProcess(m.id, handle)
    const { record } = this.own()
    const seq = record.persistMessage(e, m)
    const storedTextLength = streamRowKind(e) ? record.streams.get(m.id)?.text.length : undefined
    if (e.type === 'tool_call' || e.type === 'tool_result') this.observeCommit(e, m)
    this.host.saveIfChanged(m, () => this.host.store.sessions.upsertSession(m))
    return { seq, storedTextLength, endedTurn, rest: answered && cardOrTurn(m) === null && m.state !== 'error' ? m.state : undefined, interruptionBefore, by }
  }

  private asleep(sessionId: string, from: SessionHandle): void {
    this.settleProcess(sessionId, from)
    this.forgetProcess(sessionId)
    const m = this.host.meta.get(sessionId)
    if (m && inTurn(m.state)) this.onEvent({ type: 'state_change', sessionId, state: 'waiting_input' })
  }

  private settleProcess(sessionId: string, handle: SessionHandle): void {
    void handle.dispose().catch(() => {})
    this.turnStarts.closed(sessionId)
    this.callsOver(sessionId)
  }

  private forgetProcess(sessionId: string): void {
    this.host.dropHandle(sessionId)
    this.own().processes.running.delete(sessionId)
    this.own().restartPolicy.trustRestartNotice.delete(sessionId)
  }

  private readTurnEnd(e: NormalizedEvent, endedTurn: boolean): TurnEnd {
    const taken = endedTurn && e.sessionId ? this.host.handles.get(e.sessionId)?.turnInputs?.() : undefined
    const inputWaits = (id: string) => this.own().turnContinue.cutTurnWaits(id) || (Array.isArray(taken) && (this.host.handles.get(id)?.queuedInputs?.() ?? 0) > 0)
    const ownTurn = e.type === 'turn_complete' && !taken?.length && inputWaits(e.sessionId)
    return { ownTurn }
  }

  private noteInput(sessionId: string, inputId: string, source: InputSource, row: number | null = null): void {
    const busy = inTurn(this.host.meta.get(sessionId)?.state ?? 'idle')
    this.turnStarts.given(sessionId, inputId, source, row, !busy)
    if (source === 'person' && busy && this.host.handles.get(sessionId)?.turnInputs === undefined) this.turnStarts.joinedByPerson(sessionId)
  }

  async closeHandle(sessionId: string, handle: SessionHandle): Promise<void> {
    await handle.dispose().catch(() => {})
    this.turnStarts.closed(sessionId)
    this.callsOver(sessionId)
  }

  private endsCalls(e: NormalizedEvent): void {
    const m = e.sessionId ? this.host.meta.get(e.sessionId) : undefined
    if (m && inTurn(m.state) && !inTurn(transition(m.state, e).state)) this.callsOver(m.id, m.backgroundTasks)
  }

  callsOver(sessionId: string, goOn: readonly BackgroundTask[] = []): void {
    for (const callId of this.host.store.messages.openCalls(sessionId)) {
      if (!goOn.some((t) => t.status === 'running' && t.parentCallId === callId)) this.onEvent(toolResultEvent(sessionId, callId, false, '', 'cut off before it finished'))
    }
  }

  private wordsIn(sessionId: string, row: number): string | null {
    const { data } = PersonsRow.safeParse(this.host.store.messages.loadMessagesFrom(sessionId, row - 1, 1)[0]?.payload)
    return data ? withAttachmentPaths(data.text, data.attachments) : null
  }

  private ownTurnEnded(sessionId: string, owned: TurnStarter | undefined): void {
    console.error(`[agent-host] ${sessionId.slice(0, 8)}: its tool ended a turn of its own while an input waits to run: not the work's end (#2318)`)
    if (owned?.cut) this.own().children.children.noteContinuedCut(sessionId)
  }

  private said(e: NormalizedEvent, applied: Applied, owned: TurnWho | undefined): NormalizedEvent {
    const turnBy = e.sessionId && applied.endedTurn && this.own().context.selfCompaction.compactTurn(e.sessionId) ? { ...owned, compaction: true as const } : owned
    const endsTurn = e.type === 'turn_complete' || e.type === 'state_change' || e.type === 'error' || e.type === 'limit_reached'
    const turnSaid = turnBy && Object.keys(turnBy).length > 0 && endsTurn ? { ...e, turn: turnBy } : e
    if (applied.seq === null) return turnSaid
    return { ...turnSaid, seq: applied.seq, ...(applied.storedTextLength === undefined ? {} : { storedTextLength: applied.storedTextLength }) } as NormalizedEvent
  }

  private answerTurnEnd(e: NormalizedEvent, id: string, end: TurnEnd, nowInterrupted: Interruption | null): void {
    const press = this.modules().mail.view.pressOfEndedTurn(id)
    if (end.ownTurn || this.own().context.selfCompaction.compactTurn(id) || this.own().restartPolicy.continuingTurns.has(id)) return
    const stopWhy = stopOf(e, nowInterrupted)
    if (stopWhy) this.modules().mail.view.mailStopped(id, stopWhy, e.type === 'error' ? e.error.message : undefined, press)
  }

  private afterEvent(e: NormalizedEvent, id: string, endedTurn: boolean): void {
    const cardClosed = closesCard(e)
    if (e.type === 'approval_resolved') this.own().cards.hostCards.raiseNext(id)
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
    this.forgetCommits(id)
    this.own().restartPolicy.applyDeferredRestart(id)
  }

  private shareOf(e: Extract<NormalizedEvent, { type: 'context_update' }>): NormalizedEvent {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return e
    const model = (this.own().processes.running.get(m.id) ?? m).model
    const window = this.own().context.modelWindows.shareWindow({ ...m, model }, e)
    const { compactAt: said, capped: _capped, ...rest } = e
    const compactAt = said !== undefined && said > 0 && said < window ? said : null
    return { ...rest, window, ...(compactAt !== null ? { compactAt } : {}) }
  }

  applyStateHint(e: NormalizedEvent, m: Readonly<SessionInfo>): void {
    const live: LiveStateFields = { state: m.state, waitingSince: m.waitingSince, pendingApproval: m.pendingApproval, pendingQuestions: m.pendingQuestions, activity: m.activity, limit: m.limit, lastError: m.lastError }
    if (statesTurn(e)) this.askedAt.delete(m.id)
    if (applySessionState(live, e, Date.now()).illegal) console.warn(`[agent-host] ignored ${e.type} for ${m.id.slice(0, 8)}: ${m.state} cannot go to ${nextStateFor(e)}`)
    this.host.writeSession(m, live)
    this.trackLiveFacts(e, m)
  }

  private readonly askedAt = new Map<string, number>()

  private opensAskedTurn(e: NormalizedEvent): e is Extract<NormalizedEvent, { type: 'approval_request' | 'question_request' }> {
    const m = opensCard(e) && e.sessionId ? this.host.meta.get(e.sessionId) : undefined
    return !!m && !inTurn(m.state) && Date.now() - (this.askedAt.get(m.id) ?? 0) < ASK_WINDOW_MS
  }

  settleState(m: Readonly<SessionInfo>, change: Extract<NormalizedEvent, { type: 'state_change' }>): void {
    this.applyStateHint(change, m)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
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
        this.modules().usage.ledger.note(m.id, 'compaction')
        break
      case 'goal':
        this.host.writeSession(m, { goal: e.goal })
        break
      case 'background_tasks':
        this.host.writeSession(m, { backgroundTasks: applyBackgroundTasks(m.backgroundTasks, e) })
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
    void gitHeadSha(this.own().access.cwdFor(m))
      .then((head) => head && this.host.store.sessions.recordCommit(projectId, head, sid))
      .catch(() => {})
  }

  async deliver(sessionId: string, text: string, given: InputGiven = {}): Promise<void> {
    if (text === CONTINUE_WORDS && !given.fromApp) this.own().turnContinue.personContinues(sessionId)
    const held = this.own().turnContinue.supersede(sessionId)
    try {
      await this.deliverNow(sessionId, text, given)
    } catch (e) {
      if (held !== null) this.own().turnContinue.lost(sessionId, held)
      throw e
    }
  }

  private deliverNow(sessionId: string, text: string, { attachments, fromApp, fromAppVia = 'inline', fromPerson, fromScript, inputId = newInputId() }: InputGiven = {}): Promise<void> {
    return this.inLine(sessionId, { source: fromApp ? 'miniapp' : fromScript ? 'script' : 'person', text }, () => rpcError('Stopped before it was sent.'), (m, h, added) => {
      if (m.autoNamed && m.name === 'New session' && !fromApp && !fromScript) {
        this.host.writeSession(m, { name: truncate(text) })
        this.host.emit({ type: 'session_title', sessionId, title: m.name, auto: true })
      }
      if (fromPerson && m.interruption?.undelivered) {
        this.host.writeSession(m, { interruption: null })
        this.host.emit({ type: 'interruption', sessionId, interruption: null })
      }
      const said = { text, ...(fromApp ? { fromApp } : {}), ...(fromScript ? { fromScript } : {}), ...(attachments?.length ? { attachments } : {}) }
      const seq = this.host.store.messages.nextSeq(sessionId)
      this.host.store.messages.appendMessages([{ sessionId, seq, role: 'user', kind: 'text', payload: { ...said, ...(fromPerson ? { byPerson: true } : {}), inputId }, ts: Date.now() }])
      this.noteInput(sessionId, inputId, 'person', seq)
      this.host.writeSession(m, { lastSeq: seq })
      this.host.store.sessions.upsertSession(m)
      this.host.emit({ type: 'user_message', sessionId, seq, ...said, inputId })
      const adapterText =
        fromApp ? this.host.sessionTexts.appMessageFrame(fromApp, text, fromAppVia)
        : fromScript ? this.host.sessionTexts.scriptMessageFrame(fromScript.credential, text)
        : null
      const toAgent = attachments?.length ? { attachments } : {}
      const { input, told } = this.withNotices(sessionId, adapterText ?? text)
      const joined = withHookText(input, added)
      const apart = added !== '' && this.host.adapters.get(m.tool)?.quietInput === true
      this.askedAt.set(sessionId, Date.now())
      if (fromPerson) h.closeQuestions?.()
      if (fromPerson && !told && (apart || !added)) h.send(input, { origin: { kind: 'human' }, id: inputId, ...(apart ? { ahead: added } : {}), ...toAgent })
      else h.send(joined, { id: inputId, ...toAgent })
      this.own().apps.lateTexts.hadInput(sessionId)
    })
  }

  private inLine<T>(sessionId: string, given: HookGiven['turn.start'], stopped: (by?: string) => Error, handOver: (m: SessionInfo, h: SessionHandle, added: string) => T | Promise<T>, check = () => {}): Promise<T> {
    const session = this.host.meta.get(sessionId)
    const asked = session && !isCommand(given.text) ? this.host.hook('turn.start', hookSession(session), given) : null
    const prepare = async () => {
      const added = asked ? hookText((await asked).parts) : ''
      this.own().restartPolicy.applyDeferredRestart(sessionId)
      return added
    }
    return this.line.take(sessionId, { prepared: prepare(), missing: () => this.noProcess(sessionId), stopped }, (added) => {
      check()
      this.own().tenure.refuseWhileLettingGo()
      const m = this.own().access.openSession(sessionId)
      const h = this.host.requireHandle(sessionId)
      this.own().record.closeStream(sessionId)
      return handOver(m, h, added)
    })
  }

  private noProcess(sessionId: string): Promise<unknown> | undefined {
    const restarting = this.own().restartPolicy.deferredRestarts.get(sessionId)
    if (restarting) return restarting
    const { resuming, processesClosing } = this.own().processes
    if (this.host.handles.has(sessionId) && !resuming.has(sessionId) && !processesClosing.has(sessionId)) return undefined
    return this.wake(sessionId)
  }

  private async wake(sessionId: string): Promise<void> {
    const r = await this.own().processes.resumeSession(sessionId)
    if (!r.resumed) throw rpcError(`Could not resume the conversation: ${r.reason ?? 'unknown reason'}`, 'session_not_found')
    this.own().restartPolicy.applyDeferredRestart(sessionId)
  }

  async deliverMail(
    sessionId: string,
    input: { text: string; line: string; label?: string; audience?: 'you' | 'centralu'; skipLine?: () => boolean; id?: string; listed?: MailInput['listed']; taken?: MailInput['taken']; unread?: MailInput['unread']; by?: MailInput['by'] },
    gate: { leaving(): boolean; atRest(): boolean } = { leaving: () => false, atRest: () => true },
    late?: (e: Error) => void,
  ): Promise<void> {
    const clear = () => {
      if (gate.leaving()) throw rpcError('Centralu is restarting: the mail waits for the next host')
      if (!gate.atRest()) throw new (this.modules().mail.MailNotAtRest)()
    }
    const writeLine = () => {
      if (input.skipLine?.()) return
      const { line, mail } = input.listed ? this.modules().mail.mailLine(this.notShown(sessionId, input.listed)) : { line: input.line, mail: [] }
      if (line) this.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: input.label ?? 'mail', ...(input.audience ? { audience: input.audience } : {}), text: line, ...(mail.length ? { mail } : {}) })
    }
    const stopped = (by?: string) => {
      const { MailNotAtRest, view } = this.modules().mail
      if (input.by && view.takesTurn(sessionId)) view.mailStopped(sessionId, 'stopped', undefined, { by, at: Date.now() })
      return new MailNotAtRest()
    }
    await this.inLine(sessionId, { source: input.by ? 'mail' : 'centralu', text: input.text }, stopped, (_, handle, added) => {
      this.askedAt.set(sessionId, Date.now())
      const id = input.id ?? newInputId()
      this.noteInput(sessionId, id, input.by ?? 'centralu')
      const taken = this.modules().mail.takeInput(handle, this.withNotices(sessionId, withHookText(input.text, added)).input, { ...(late ? { late } : {}), id, ...(input.listed ? { read: writeLine } : {}), ...(input.unread ? { unread: input.unread } : {}), taken: () => (input.taken?.(), writeLine()) })
      this.own().apps.lateTexts.hadInput(sessionId)
      return taken
    }, clear)
  }

  private notShown(sessionId: string, listed: NonNullable<MailInput['listed']>): NonNullable<MailInput['listed']> {
    const shown = new Set(this.host.store.messages.shownMail(sessionId, listed.map((l) => l.messageId)))
    return listed.filter((l) => !shown.has(l.messageId))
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
    this.askedAt.set(sessionId, Date.now())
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
