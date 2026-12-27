import type { ApprovalDecision, ApprovalDetail, ApprovalScope } from '@cc/protocol/client'
import { alwaysAllowKey, APPROVAL_GONE } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { SessionStore } from './session-store.js'
import type { Emit } from './event-bus.js'
import type { RulesMock } from './rules.js'
import { mockError } from './mock-error.js'

export class ApprovalsMock {
  readonly approvalAnswers: { sessionId: string; requestId: string; decision: ApprovalDecision }[] = []
  readonly approvalScopes: (ApprovalScope | null)[] = []
  private readonly answered = new Map<string, string>()
  readonly agents: Pick<HostCalls['agents'], 'respondApproval' | 'answerQuestion'> = {
    respondApproval: async ({ sessionId, requestId, decision, scope, matcher }) => {
      const held = this.store.sessions.get(sessionId)
      const pending = held?.pendingApproval?.requestId === requestId ? held.pendingApproval : null
      if (held && !pending && this.answered.get(requestId) === sessionId) return { ok: true, used: false }
      if (held && !pending) {
        this.emit({ type: 'approval_resolved', sessionId, requestId, decision: 'deny' })
        throw mockError(APPROVAL_GONE)
      }
      this.approvalAnswers.push({ sessionId, requestId, decision })
      this.approvalScopes.push(scope ?? null)
      this.answered.set(requestId, sessionId)
      const key = pending ? alwaysAllowKey(pending.detail) : ''
      if (decision === 'always' && matcher !== undefined && key !== '' && matcher === key && held) {
        this.rulesMock.addRule({
          scope: scope ?? 'session',
          matcher,
          decision: 'allow',
          ...(scope === 'project' ? { projectId: held.projectId ?? null } : { sessionId }),
        })
      }
      this.emit({ type: 'approval_resolved', sessionId, requestId, decision })
      if (requestId.startsWith('cap-')) {
        this.emit({ type: 'state_change', sessionId, state: 'working' })
        this.emit({
          type: 'message_delta',
          sessionId,
          role: 'assistant',
          text: decision === 'deny' ? 'The mini app was not allowed to go on.' : 'The mini app went on and finished.',
        })
        this.emit({ type: 'turn_complete', sessionId })
      }
      return { ok: true, used: true }
    },
    answerQuestion: async ({ sessionId, requestId, answers }) => {
      this.emit({ type: 'question_resolved', sessionId, requestId })
      this.emit({
        type: 'message_delta',
        sessionId,
        role: 'assistant',
        text: `Answer received: ${answers.map((a) => a.answers.join('+')).join(' | ')}`,
      })
      this.emit({ type: 'turn_complete', sessionId })
    },
  }
  requestApproval(sessionId: string, detail: ApprovalDetail, requestId = `req-${this.clock.next()}`): string {
    this.emit({ type: 'approval_request', sessionId, requestId, detail })
    return requestId
  }

  replaceApprovalUnseen(sessionId: string, detail: ApprovalDetail, requestId: string): void {
    const s = this.store.sessions.get(sessionId)
    if (s) s.pendingApproval = { requestId, detail }
  }

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly store: SessionStore,
    private readonly rulesMock: RulesMock,
  ) {}
}
