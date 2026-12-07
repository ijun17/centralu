import { declare, type Declaration } from '../../rpc/declare.js'
import type { AutoCompactPlan } from './port.js'
import { session } from '../../links/routes.js'

/** The RPC methods of sessions/context (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<{ mgr: { autoCompactFor(sessionId: string): AutoCompactPlan } }>[] = [
  declare('agents.autoCompact', {
    /** A read: where a session's agent compacts by itself (#1376) */
    rights: 'everyday',
    route: session(),
    handler: async (p, { mgr }) => mgr.autoCompactFor(p.sessionId),
  }),
]
