import type { SessionEvents, TurnContinue } from './port.js'
import type { InputGiven } from './session-events.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { ApprovalDecision, ApprovalScope, Attachment, NormalizedEvent, QuestionAnswer, RpcParams, RpcResult, SessionInfo } from '@cc/protocol'
import { alwaysAllowKey, APPROVAL_GONE, cardOrTurn, newInputId } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import { rpcError } from '../kernel/rpc-error.js'
import { inTurn } from '../idle.js'
import type { TurnWait } from './turn-wait.js'
import type { AppMessageSource, AppViewPlace } from './session-texts.js'
import type { SessionCards } from './cards/port.js'

const SCRIPT_ATTACHMENTS = "A script's attachments do not reach the agent. Put the file's path in the text instead."

export type TurnInputsHost = Pick<SessionCore, 'emit' | 'handles' | 'meta' | 'store'> & Pick<SessionTable, 'requireHandle' | 'sessionOf'>

export type TurnInputsOwn = {
  readonly cards: Pick<SessionCards, 'approvalRules' | 'hostCards'>
  readonly events: Pick<SessionEvents, 'deliver' | 'onEvent' | 'turnHooks'>
  readonly turnContinue: Pick<TurnContinue, 'cancel' | 'stopContinue'>
}

export class TurnInputs {
  constructor(
    private readonly host: TurnInputsHost,
    private readonly own: () => TurnInputsOwn,
  ) {}

  readonly turnObservers = new Map<string, Set<TurnWait>>()
  private readonly sending = new Map<string, Promise<void>>()
  private readonly answeredApprovals = new Set<string>()

  async send(sessionId: string, text: string, attachments?: Attachment[], { id: given, after = 0, ...from }: Pick<InputGiven, 'fromPerson' | 'fromScript'> & { id?: string | undefined; after?: number | undefined } = {}): Promise<void> {
    if (from.fromScript && attachments?.length) throw rpcError(SCRIPT_ATTACHMENTS, 'refused')
    const id = given ?? newInputId()
    const key = `${sessionId} ${id}`
    const under = this.sending.get(key)
    if (under) return under
    if (given && this.storedAs(sessionId, id, after) !== null) return
    const delivery = this.own().events.deliver(sessionId, text, { ...(attachments ? { attachments } : {}), ...from, fromPerson: from.fromPerson === true && !from.fromScript, inputId: id })
    this.sending.set(key, delivery)
    await delivery.finally(() => this.sending.delete(key))
  }

  async sent({ sessionId, id, after }: RpcParams<'agents.sent'>): Promise<RpcResult<'agents.sent'>> {
    await this.sending.get(`${sessionId} ${id}`)?.catch(() => {})
    return { seq: this.storedAs(sessionId, id, after) }
  }

  private storedAs(sessionId: string, id: string, after: number): number | null {
    return this.host.store.messages.loadUserRowsFrom(sessionId, after).find(({ payload }) => isObj(payload) && payload.inputId === id)?.seq ?? null
  }

  async sendFromApp(sessionId: string, text: string, app: AppMessageSource, place: AppViewPlace = 'inline'): Promise<void> {
    return this.own().events.deliver(sessionId, text, { fromApp: app, fromAppVia: place })
  }

  respondApproval(
    sessionId: string,
    requestId: string,
    decision: ApprovalDecision,
    scope?: ApprovalScope,
    matcher?: string,
  ): void {
    const { projectId, pendingApproval: pending } = this.host.sessionOf(sessionId)
    const { approvalRules, hostCards } = this.own().cards
    const key = pending?.requestId === requestId ? alwaysAllowKey(pending.detail) : ''
    const remembered = decision === 'always' && matcher !== undefined && key !== '' && matcher === key ? matcher : undefined
    const card = `${sessionId} ${requestId}`
    const again = this.answeredApprovals.has(card)
    let landed = false
    this.answeredApprovals.add(card)
    try {
      landed = hostCards.answerHostAsk(sessionId, requestId, decision) || (this.host.handles.get(sessionId)?.respondApproval(requestId, decision, scope, remembered) ?? false)
    } finally {
      if (!landed && !again) this.answeredApprovals.delete(card)
    }
    if (!landed) {
      if (again) return
      this.cardGone({ type: 'approval_resolved', sessionId, requestId, decision: 'deny' }, pending?.requestId === requestId)
      throw rpcError(APPROVAL_GONE, 'approval_gone')
    }
    const oldest = this.answeredApprovals.values().next()
    if (this.answeredApprovals.size > 256 && !oldest.done) this.answeredApprovals.delete(oldest.value)

    if (remembered) approvalRules.rememberAlways(sessionId, projectId, scope, remembered)
  }

  answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): void {
    const { pendingQuestions } = this.host.sessionOf(sessionId)
    const landed = this.host.handles.get(sessionId)?.answerQuestion?.(requestId, answers) ?? false
    if (!landed) {
      this.cardGone({ type: 'question_resolved', sessionId, requestId }, pendingQuestions.some((q) => q.requestId === requestId))
      throw rpcError('That question is already gone. Your answer was not delivered.', 'question_gone')
    }
  }

  private cardGone(e: NormalizedEvent, stands: boolean): void {
    if (stands) this.own().events.onEvent(e)
    else this.host.emit(e)
  }

  interrupt(sessionId: string): void {
    const unsent = this.own().events.turnHooks.stop(sessionId)
    const hadWait = this.own().turnContinue.stopContinue(sessionId)
    const took = this.own().turnContinue.cancel(sessionId)
    const waiting = took === 'waiting' || took === 'sending'
    const m = this.host.meta.get(sessionId)
    if (!waiting && cardOrTurn(m ?? { state: 'idle' }) === null && (unsent || hadWait || (m && !this.host.handles.has(sessionId)))) return
    const handle = waiting ? this.host.handles.get(sessionId) : this.host.requireHandle(sessionId)
    for (const observer of this.turnObservers.get(sessionId) ?? []) observer.stoppedByPerson = true
    if (waiting) this.own().events.onEvent({ type: 'state_change', sessionId, state: 'waiting_input', reason: 'interrupted' })
    else handle?.interrupt()
  }

  turnRunning(m: SessionInfo): boolean {
    return inTurn(m.state)
  }
}
