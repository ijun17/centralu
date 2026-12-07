import { declare, type Declaration } from '../../rpc/declare.js'
import type { WholeHostContext } from '../../rpc/whole-host.js'
import { fields, session, sessionInfo } from '../../links/routes.js'

/** The RPC methods of sessions/handoff (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('agents.exportHandoffRecord', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, toTool }, { mgr }) => {
      return mgr.handoffNotes.exportHandoffRecord(sessionId, toTool)
    },
  }),
  declare('agents.handoff', {
    /**
     * Always asks (Fable r9 H1): it may archive the original, and the successor takes the original's preset, which the
     * params do not carry. The person's window has the full credential and sees no card
     */
    rights: 'asks',
    // On the session's own machine, so a linked machine's original is archived there
    route: session(fields({ heir: sessionInfo })),
    handler: async ({ sessionId, tool, deleteOld }, { mgr }, ctx) => ({ heir: await mgr.handoff(sessionId, { tool, deleteOld }, ctx?.window === true) }),
  }),
]
