import type { NormalizedEvent } from '@cc/protocol'
import { stepLine } from './tool-titles.js'

export function subagentSteps(sessionId: string, parentCallId: string, events: readonly NormalizedEvent[]): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  for (const e of events) {
    if (e.type === 'tool_call') out.push({ type: 'tool_output_delta', sessionId, callId: parentCallId, text: `${stepLine(e.summary)}\n` })
    if (e.type === 'message_delta' || (e.type === 'reasoning_delta' && e.text) || e.type === 'tool_call' || e.type === 'tool_result') {
      out.push({ type: 'subagent_event', sessionId, parentCallId, step: e })
    } else if (e.type === 'files_touched') out.push(e)
  }
  return out
}
