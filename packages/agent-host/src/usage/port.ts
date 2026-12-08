import type { CacheBilling } from '../adapters/contract.js'
import type { UsageRecords } from '../dev-services/store/usage-history.js'
import type { CacheLedger } from './cache-ledger.js'
import type { UsageRecorder } from './usage-recorder.js'
import type { addRow, HistoryNames, tokensOf } from './usage-history.js'
import type { ToolName, UsageHistory, UsageHistoryBy } from '@cc/protocol'

export type { CacheLedger } from './cache-ledger.js'
export type { UsageRecorder } from './usage-recorder.js'

export type UsageDeps = {
  /** How a tool's requests are billed for their cache (its adapter's `cacheBilling`) */
  readonly billingOf: (tool: ToolName) => CacheBilling
  readonly usage: UsageRecords
  readonly accountOf: (tool: ToolName) => Promise<string>
  /** Who a session and a project are by id, read when the history is asked: an archived session's name too */
  readonly names: () => HistoryNames
}

/** What `usage.history` and usage_history ask: a span, how it is grouped, and what it is counted by */
export type HistoryRequest = { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy; tool?: ToolName }

/**
 * The usage, built once for the host: the cache ledger and the recorder the sessions feed, `usage.history`'s answer, and the
 * row sums usage_history's text takes
 */
export type HostUsage = {
  readonly ledger: CacheLedger
  readonly recorder: UsageRecorder
  /** Usage over time (docs/agent-host/usage.md "Usage over time"): an earlier run's figures come back, and this run's are recorded */
  startHistory(liveTools: () => ToolName[], read: (tool: ToolName) => Promise<unknown>): void
  /** `usage.history` (docs/agent-host/usage.md "Usage over time"): what this host stored of the limit windows and of the tokens per hour, what is still in memory counted too */
  historyFor(p: HistoryRequest): UsageHistory
  readonly addRow: typeof addRow
  readonly tokensOf: typeof tokensOf
}
