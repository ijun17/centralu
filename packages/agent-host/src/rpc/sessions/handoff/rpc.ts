import { declare, type Declaration, type WholeHostContext } from '../../declare.js'
import { session } from '../../../links/routes.js'

/** The RPC methods of sessions/handoff (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('agents.exportHandoffRecord', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, toTool }, { mgr }) => {
      return mgr.handoffNotes.exportHandoffRecord(sessionId, toTool)
    },
  }),
]
