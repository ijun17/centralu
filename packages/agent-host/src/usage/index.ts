import { CacheLedger } from './cache-ledger.js'
import { addRow, tokensOf, usageHistory } from './usage-history.js'
import { UsageRecorder } from './usage-recorder.js'
import type { HostUsage, UsageDeps } from './port.js'
import { errorMessage } from '@cc/protocol'
import { DAY_MS, HOUR_MS, hourFloor } from '../kernel/time-constants.js'

export type { CacheLedger, HistoryRequest, HostUsage, UsageDeps, UsageRecorder } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The usage, built once for the host (docs/architecture.md §2) */
export function wire(deps: UsageDeps): HostUsage {
  const recorder = new UsageRecorder(deps.usage, { accountOf: deps.accountOf })
  const ledger = new CacheLedger(Date.now(), deps.billingOf)
  return {
    ledger,
    recorder,
    startHistory: (liveTools, read) => {
      try {
        deps.usage.sweepOrphans()
        const now = Date.now()
        ledger.restore(deps.usage.buckets(hourFloor(now - DAY_MS), now + HOUR_MS))
      } catch (err) {
        console.error(`[usage] could not restore the cache figures: ${errorMessage(err)}`)
      }
      recorder.start(liveTools, read)
    },
    historyFor: (p) => {
      recorder.flush()
      return usageHistory(deps.usage, { from: Date.parse(p.from), to: Date.parse(p.to), groupBy: p.groupBy, by: p.by, ...(p.tool ? { tool: p.tool } : {}) }, deps.names())
    },
    addRow,
    tokensOf,
  }
}
