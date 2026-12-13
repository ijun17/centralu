import { asObj, str } from '../../kernel/json-value.js'
import type { NormalizedEvent } from '@cc/protocol'

const UNNAMED = ''

export class StreamedMessages {
  private readonly streamed = new Set<string>()

  join(n: { method: string; params?: unknown }, events: NormalizedEvent[]): NormalizedEvent[] {
    const p = asObj(n.params)
    if (n.method === 'item/agentMessage/delta') {
      if (events.some((e) => e.type === 'message_delta' && e.text)) this.streamed.add(str(p.itemId) || UNNAMED)
      return events
    }
    if (n.method === 'turn/completed') this.streamed.clear()
    if (n.method !== 'item/completed') return events
    const item = asObj(p.item)
    if (str(item.type) !== 'agentMessage' || this.streamed.delete(str(item.id)) || this.streamed.has(UNNAMED)) return events
    return events.map((e) => (e.type === 'message_delta' ? { ...e, text: str(item.text) } : e))
  }
}
