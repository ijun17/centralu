import { declare, type Declaration } from '../../rpc/declare.js'
import type { SessionHandoff } from './port.js'
import { fields, HUB, session, sessionInfo } from '../../links/routes.js'

export const DECLARATIONS: readonly Declaration<{ readonly handoffs: Pick<SessionHandoff, 'handoffFlow' | 'handoffNotes'> }>[] = [
  declare('agents.exportHandoffRecord', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, toTool }, { handoffs }) => {
      return handoffs.handoffNotes.exportHandoffRecord(sessionId, toTool)
    },
  }),
  declare('agents.handoff', {
    rights: 'asks',
    route: session(fields({ heir: sessionInfo })),
    handler: async ({ sessionId, tool, deleteOld }, { handoffs }, ctx) => ({ heir: await handoffs.handoffFlow.forWindow(sessionId, { tool, deleteOld }, ctx?.window === true) }),
  }),
  declare('assistant.reset', {
    rights: 'asks',
    route: HUB,
    handler: async (_p, { handoffs }) => handoffs.handoffFlow.resetAssistant(),
  }),
]
