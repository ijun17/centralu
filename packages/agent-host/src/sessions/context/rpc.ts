import { declare, type Declaration, type WholeHostContext } from '../../rpc/declare.js'
import { session } from '../../links/routes.js'

/** The RPC methods of sessions/context (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('agents.autoCompact', {
    /** A read: where a session's agent compacts by itself (#1376) */
    rights: 'everyday',
    route: session(),
    handler: async (p, { mgr }) => mgr.autoCompactFor(p.sessionId),
  }),
]
