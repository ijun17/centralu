import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { ApprovalDecision, ApprovalScope, QuestionAnswer } from '@cc/protocol'
import type { SessionCards } from './port.js'
import { session, MERGE } from '../../links/routes.js'

type CardsContext = {
  readonly inputs: {
    respondApproval(sessionId: string, requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): boolean
    answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): void
  }
  readonly cards: Pick<SessionCards, 'approvalRules'>
}

export const DECLARATIONS: readonly Declaration<CardsContext>[] = [
  declare('agents.respondApproval', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, decision, scope, matcher }, { inputs }) => ({ ok: true, used: inputs.respondApproval(sessionId, requestId, decision, scope, matcher) }),
  }),
  declare('agents.answerQuestion', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, answers }, { inputs }) => ack(inputs.answerQuestion(sessionId, requestId, answers)),
  }),
  declare('approvals.deleteRule', {
    rights: 'everyday',
    route: MERGE,
    handler: async (p, { cards }) => ack(cards.approvalRules.deleteApprovalRule(p.id)),
  }),
  declare('approvals.rules', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { cards }) => cards.approvalRules.listApprovalRules(),
  }),
]
