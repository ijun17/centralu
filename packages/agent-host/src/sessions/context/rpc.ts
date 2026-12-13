import { declare, type Declaration } from '../../rpc/declare.js'
import type { SessionContext } from './port.js'
import type { SessionTable } from '../session-core.js'
import { session } from '../../links/routes.js'

export const DECLARATIONS: readonly Declaration<{ table: Pick<SessionTable, 'sessionOf'>; context: Pick<SessionContext, 'autoCompactPlan'> }>[] = [
  declare('agents.autoCompact', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { context, table }) => {
      return context.autoCompactPlan(table.sessionOf(p.sessionId))
    },
  }),
]
