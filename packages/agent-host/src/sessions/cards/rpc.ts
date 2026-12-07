import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { ApprovalDecision, ApprovalScope, QuestionAnswer } from '@cc/protocol'
import type { SessionCards } from './port.js'
import { session, MERGE } from '../../links/routes.js'

/** The RPC methods of sessions/cards (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach: the answers to the adapter's cards, and the remembered approvals */
type CardsContext = {
  mgr: {
    /** `TurnInputs.respondApproval` and `.answerQuestion`, typed here: turn-inputs.ts imports back into this module */
    readonly inputs: {
      respondApproval(sessionId: string, requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): void
      answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): void
    }
    readonly cards: Pick<SessionCards, 'approvalRules'>
  }
}

export const DECLARATIONS: readonly Declaration<CardsContext>[] = [
  declare('agents.respondApproval', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, decision, scope, matcher }, { mgr }) => ack(mgr.inputs.respondApproval(sessionId, requestId, decision, scope, matcher)),
  }),
  declare('agents.answerQuestion', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, answers }, { mgr }) => ack(mgr.inputs.answerQuestion(sessionId, requestId, answers)),
  }),
  declare('approvals.deleteRule', {
    rights: 'everyday',
    route: MERGE,
    handler: async (p, { mgr }) => ack(mgr.cards.approvalRules.deleteApprovalRule(p.id)),
  }),
  declare('approvals.rules', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { mgr }) => mgr.cards.approvalRules.listApprovalRules(),
  }),
]
