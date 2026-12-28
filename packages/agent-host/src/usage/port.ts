import type { CacheBilling } from '../adapters/contract.js'
import type { UsageRecords } from '../dev-services/store/usage-history.js'
import type { CacheLedger } from './cache-ledger.js'
import type { UsageRecorder } from './usage-recorder.js'
import type { addRow, HistoryNames, tokensOf } from './usage-history.js'
import type { ToolName, UsageHistory, UsageHistoryBy } from '@cc/protocol'

export type { CacheLedger } from './cache-ledger.js'
export type { UsageRecorder } from './usage-recorder.js'

export type UsageDeps = {
  readonly billingOf: (tool: ToolName) => CacheBilling | undefined
  readonly usage: UsageRecords
  readonly accountOf: (tool: ToolName) => Promise<string>
  readonly names: () => HistoryNames
}

export type HistoryRequest = { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy; tool?: ToolName }

export type HostUsage = {
  readonly ledger: CacheLedger
  readonly recorder: UsageRecorder
  startHistory(liveTools: () => ToolName[], read: (tool: ToolName) => Promise<unknown>): void
  historyFor(p: HistoryRequest): UsageHistory
  readonly addRow: typeof addRow
  readonly tokensOf: typeof tokensOf
}
