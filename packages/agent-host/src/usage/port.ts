import type { CacheBilling } from '../adapters/contract.js'
import type { UsageRecords } from '../dev-services/store/usage-history.js'
import type { CacheLedger } from './cache-ledger.js'
import type { UsageRecorder } from './usage-recorder.js'
import type { addRow, tokensOf, usageHistory } from './usage-history.js'
import type { ToolName } from '@cc/protocol'

export type { CacheLedger } from './cache-ledger.js'
export type { UsageRecorder } from './usage-recorder.js'

export type UsageDeps = {
  /** How a tool's requests are billed for their cache (its adapter's `cacheBilling`) */
  readonly billingOf: (tool: ToolName) => CacheBilling
  readonly usage: UsageRecords
  readonly accountOf: (tool: ToolName) => Promise<string>
}

/**
 * The usage, built once for the host: the cache ledger and the recorder the sessions feed, `usage.history`'s answer, and the
 * row sums usage_history's text takes
 */
export type HostUsage = {
  readonly ledger: CacheLedger
  readonly recorder: UsageRecorder
  readonly history: typeof usageHistory
  readonly addRow: typeof addRow
  readonly tokensOf: typeof tokensOf
}
