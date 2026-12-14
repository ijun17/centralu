import { declare, type Declaration } from '../rpc/declare.js'
import { historyResult, usageResult } from '../links/routes.js'
import type { ToolQueries, ToolRegistry } from '../sessions/port.js'
import type { HostUsage } from './port.js'

type UsageContext = {
  readonly toolQueries: Pick<ToolQueries, 'usageFor'>
  readonly toolRegistry: Pick<ToolRegistry, 'accountFor'>
  readonly usage: Pick<HostUsage, 'historyFor'>
}

export const DECLARATIONS: readonly Declaration<UsageContext>[] = [
  declare('agents.usage', {
    rights: 'everyday',
    route: { kind: 'machine', result: usageResult, sharesAccount: true },
    handler: async ({ tool, limits, settle, poll }, { toolQueries }) => {
      return toolQueries.usageFor(tool, { limits, settle, poll })
    },
  }),
  declare('agents.account', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { toolRegistry }) => toolRegistry.accountFor(p.tool),
  }),
  declare('usage.history', {
    rights: 'everyday',
    route: { kind: 'machine', result: historyResult },
    handler: async (p, { usage }) => usage.historyFor(p),
  }),
]
