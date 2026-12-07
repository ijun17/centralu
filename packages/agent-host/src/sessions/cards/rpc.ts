import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { WholeHostContext } from '../../rpc/whole-host.js'
import { session, MERGE } from '../../links/routes.js'

/** The RPC methods of sessions/cards (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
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
    handler: async (p, { mgr }) => ack(mgr.approvalRules.deleteApprovalRule(p.id)),
  }),
  declare('approvals.rules', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { mgr }) => mgr.approvalRules.listApprovalRules(),
  }),
]
