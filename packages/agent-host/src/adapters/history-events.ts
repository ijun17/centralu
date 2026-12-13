import type { NormalizedEvent } from '@cc/protocol'
import type { HistoryEvent, HistoryMessage } from './contract.js'

export const HISTORY_SESSION = ''

const isHistoryEvent = (e: NormalizedEvent): e is HistoryEvent => e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'compaction'

export function historyEvents(events: readonly NormalizedEvent[], ts?: number): HistoryMessage[] {
  return events.filter(isHistoryEvent).map((event) => ({ role: 'system', event: withinOutput(event), ...(ts !== undefined ? { ts } : {}) }))
}

export const HISTORY_OUTPUT_CHARS = 20_000

export const HISTORY_TOOL_ROWS = 400

function withinOutput(e: HistoryEvent): HistoryEvent {
  if (e.type !== 'tool_result' || !e.output || e.output.length <= HISTORY_OUTPUT_CHARS) return e
  return { ...e, output: `${e.output.slice(0, HISTORY_OUTPUT_CHARS)}\n… (the rest was not read back: ${e.output.length} characters in all)` }
}

export const countsAsLine = (h: HistoryMessage): boolean => h.role !== 'system' || h.event.type === 'compaction'

export function lastLines(lines: readonly HistoryMessage[], limit: number): HistoryMessage[] {
  if (limit <= 0) return []
  let from = 0
  let counted = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (countsAsLine(lines[i]!) && ++counted === limit) {
      from = i
      break
    }
  }
  const kept = lines.slice(from)
  const calls = new Set<string>()
  let rows = 0
  for (let i = kept.length - 1; i >= 0; i--) {
    const id = callIdOf(kept[i]!)
    if (id === null) continue
    if (!calls.has(id)) {
      if (rows >= HISTORY_TOOL_ROWS) continue
      calls.add(id)
    }
    rows++
  }
  return kept.filter((h) => {
    const id = callIdOf(h)
    return id === null || calls.has(id)
  })
}

const callIdOf = (h: HistoryMessage): string | null =>
  h.role === 'system' && (h.event.type === 'tool_call' || h.event.type === 'tool_result') ? h.event.callId : null
