import { CacheLedger } from './cache-ledger.js'
import { addRow, tokensOf, usageHistory } from './usage-history.js'
import { UsageRecorder } from './usage-recorder.js'
import type { HostUsage, UsageDeps } from './port.js'

export type { CacheLedger, HistoryRequest, HostUsage, UsageDeps, UsageRecorder } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The usage, built once for the host (docs/architecture.md §2) */
export function wire(deps: UsageDeps): HostUsage {
  const recorder = new UsageRecorder(deps.usage, { accountOf: deps.accountOf })
  return {
    ledger: new CacheLedger(Date.now(), deps.billingOf),
    recorder,
    historyFor: (p) => {
      recorder.flush()
      return usageHistory(deps.usage, { from: Date.parse(p.from), to: Date.parse(p.to), groupBy: p.groupBy, by: p.by, ...(p.tool ? { tool: p.tool } : {}) }, deps.names())
    },
    addRow,
    tokensOf,
  }
}
