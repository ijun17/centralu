/* What a test outside usage builds or reads of it without a whole host: the values its front door gives the host through `wire()` */

export { CacheLedger } from './cache-ledger.js'
import { addRow, tokensOf } from './usage-history.js'
import type { HostUsage } from './port.js'

export { addRow, tokensOf, usageHistory } from './usage-history.js'
export { UsageRecorder } from './usage-recorder.js'

/** Usage as a tool's call reaches it, in a test that reads no history: the row sums, and a history that is not there */
export const TOOL_USAGE: Pick<HostUsage, 'addRow' | 'tokensOf' | 'historyFor'> = {
  addRow,
  tokensOf,
  historyFor: () => {
    throw new Error('this test reads no usage history')
  },
}
