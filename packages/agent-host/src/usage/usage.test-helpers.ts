export { CacheLedger } from './cache-ledger.js'
import { addRow, tokensOf } from './usage-history.js'
import type { HostUsage } from './port.js'

export { addRow, tokensOf, usageHistory } from './usage-history.js'
export { UsageRecorder } from './usage-recorder.js'

export const TOOL_USAGE: Pick<HostUsage, 'addRow' | 'tokensOf' | 'historyFor'> = {
  addRow,
  tokensOf,
  historyFor: () => {
    throw new Error('this test reads no usage history')
  },
}
