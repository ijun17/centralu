import { CacheLedger } from './cache-ledger.js'
import { addRow, tokensOf, usageHistory } from './usage-history.js'
import { UsageRecorder } from './usage-recorder.js'
import type { HostUsage, UsageDeps } from './port.js'

export type { CacheLedger, HostUsage, UsageDeps, UsageRecorder } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The usage, built once for the host (docs/architecture.md §2) */
export function wire(deps: UsageDeps): HostUsage {
  return {
    ledger: new CacheLedger(Date.now(), deps.billingOf),
    recorder: new UsageRecorder(deps.usage, { accountOf: deps.accountOf }),
    history: usageHistory,
    addRow,
    tokensOf,
  }
}
