import { isNewerVersion } from '@cc/protocol'

const TRACKED_INPUT_SINCE = '2.1.289'

const INPUT_RECEIPT_SINCE = '2.1.288'

type InitMsg = { claude_code_version?: unknown; capabilities?: unknown }

function atLeast(m: InitMsg, since: string): boolean {
  const version = typeof m.claude_code_version === 'string' ? /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(m.claude_code_version.trim())?.[0] : undefined
  return !!version && !isNewerVersion(since, version)
}

export function tracksInputs(m: InitMsg): boolean {
  return atLeast(m, TRACKED_INPUT_SINCE) && Array.isArray(m.capabilities) && m.capabilities.includes('interrupt_receipt_v1') && m.capabilities.includes('interrupt_cancel_queued_v1')
}

export function receiptsInputs(m: InitMsg): boolean {
  return atLeast(m, INPUT_RECEIPT_SINCE)
}
