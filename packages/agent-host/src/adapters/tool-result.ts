import type { NormalizedEvent } from '@cc/protocol'

export const RESULT_SUMMARY_CHARS = 2000

export function toolResultEvent(sessionId: string, callId: string, ok: boolean, output: string, note?: string): NormalizedEvent {
  return {
    type: 'tool_result',
    sessionId,
    callId,
    ok,
    summary: output ? output.slice(0, RESULT_SUMMARY_CHARS) : note ? `(${note})` : '',
    ...(output ? { output } : {}),
  }
}
