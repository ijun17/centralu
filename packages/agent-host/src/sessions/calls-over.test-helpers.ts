import type { NormalizedEvent, StoredMessage } from '@cc/protocol'

export const CUT = '(cut off before it finished)'
export const END = 'the turn ends'
const ENDS: ReadonlySet<NormalizedEvent['type']> = new Set(['turn_complete', 'error', 'limit_reached'])

export const callsOf = (events: readonly NormalizedEvent[]) =>
  events.flatMap((e) =>
    e.type === 'tool_call' ? [`${e.callId} runs`] : e.type === 'tool_result' ? [`${e.callId} ${e.ok ? 'done' : e.summary}`] : ENDS.has(e.type) ? [END] : [],
  )

export const callsIn = (rows: readonly StoredMessage[]) => callsOf(rows.map((r) => r.payload as NormalizedEvent)).filter((c) => c !== END)
