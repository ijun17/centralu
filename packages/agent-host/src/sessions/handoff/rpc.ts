import { declare, type Declaration } from '../../rpc/declare.js'
import type { SessionHandoff } from './port.js'
import { fields, HUB, session, sessionInfo } from '../../links/routes.js'

/** The RPC methods of sessions/handoff (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<{ readonly handoffs: Pick<SessionHandoff, 'handoffFlow' | 'handoffNotes'> }>[] = [
  declare('agents.exportHandoffRecord', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, toTool }, { handoffs }) => {
      return handoffs.handoffNotes.exportHandoffRecord(sessionId, toTool)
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
    handler: async ({ sessionId, tool, deleteOld }, { handoffs }, ctx) => ({ heir: await handoffs.handoffFlow.forWindow(sessionId, { tool, deleteOld }, ctx?.window === true) }),
  }),
  declare('assistant.reset', {
    // As `agents.handoff`, which hands the Assistant off: it archives the Assistant
    rights: 'asks',
    route: HUB,
    handler: async (_p, { handoffs }) => handoffs.handoffFlow.resetAssistant(),
  }),
]
