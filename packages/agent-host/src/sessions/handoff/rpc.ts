import { declare, personsWindow, type Declaration, type HubsKnown } from '../../rpc/declare.js'
import type { SessionHandoff } from './port.js'
import { fields, HUB, session, sessionInfo } from '../../links/routes.js'

export const DECLARATIONS: readonly Declaration<{ readonly hubs?: HubsKnown; readonly handoffs: Pick<SessionHandoff, 'handoffFlow'> }>[] = [
  declare('agents.handoff', {
    rights: 'asks',
    route: session(fields({ heir: sessionInfo })),
    handler: async ({ sessionId, tool, deleteOld, by }, { handoffs, hubs }, ctx) =>
      by ? handoffs.handoffFlow.forHubsAssistant(sessionId, tool) : { heir: await handoffs.handoffFlow.forWindow(sessionId, { tool, deleteOld }, personsWindow(ctx, hubs)) },
  }),
  declare('assistant.reset', {
    rights: 'asks',
    route: HUB,
    handler: async (_p, { handoffs }) => handoffs.handoffFlow.resetAssistant(),
  }),
]
