import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { ApprovalDecision, QuestionAnswer } from '@cc/protocol'
import { session } from '../../links/routes.js'

type CardsContext = {
  readonly inputs: {
    respondApproval(sessionId: string, requestId: string, decision: ApprovalDecision): boolean
    answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]): void
  }
}

export const DECLARATIONS: readonly Declaration<CardsContext>[] = [
  declare('agents.respondApproval', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, decision }, { inputs }) => ({ ok: true, used: inputs.respondApproval(sessionId, requestId, decision) }),
  }),
  declare('agents.answerQuestion', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, requestId, answers }, { inputs }) => ack(inputs.answerQuestion(sessionId, requestId, answers)),
  }),
]
