import { asObj, str } from '../../kernel/json-value.js'
import type { NormalizedEvent } from '@cc/protocol'

export class ReasoningParts {
  private item: string | null = null

  reset(): void {
    this.item = null
  }

  join(n: { method: string; params?: unknown }, events: NormalizedEvent[]): NormalizedEvent[] {
    if (n.method !== 'item/reasoning/summaryTextDelta') return events
    const p = asObj(n.params)
    const item = str(p.itemId)
    if (!item) return events
    if (!events.some((e) => e.type === 'reasoning_delta' && e.text)) return events
    const apart = this.item !== null && this.item !== item
    this.item = item
    if (!apart || (typeof p.summaryIndex === 'number' && p.summaryIndex > 0)) return events
    return events.map((e) => (e.type === 'reasoning_delta' && e.text ? { ...e, text: `\n\n${e.text}` } : e))
  }
}
