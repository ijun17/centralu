import { declare, type Declaration } from '../rpc/declare.js'
import type { WholeHostContext } from '../rpc/whole-host.js'
import { historyResult, usageResult } from '../links/routes.js'

/** The RPC methods of usage (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('agents.usage', {
    rights: 'everyday',
    route: { kind: 'machine', result: usageResult, sharesAccount: true },
    handler: async ({ tool, limits, settle }, { mgr }) => {
      return mgr.toolQueries.usageFor(tool, { limits, settle })
    },
  }),
  declare('agents.account', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { mgr }) => mgr.toolRegistry.accountFor(p.tool),
  }),
  declare('usage.history', {
    rights: 'everyday',
    route: { kind: 'machine', result: historyResult },
    handler: async (p, { mgr }) => mgr.toolQueries.usageHistory(p),
  }),
]
