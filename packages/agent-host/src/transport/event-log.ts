import { randomUUID } from 'node:crypto'
import { miniappEventName, type NormalizedEvent } from '@cc/protocol'

export type LoggedEvent = { seq: number; type: NormalizedEvent['type']; frame: string; miniappNamed: string }

const eventFrame = (seq: number, body: string): string => `{"kind":"event","seq":${seq},"event":${body}}`

export class EventLog {
  private buf: LoggedEvent[] = []
  private sizes: number[] = []
  private chars = 0
  private seq = 0
  readonly streamEpoch: string = randomUUID()

  constructor(
    private capacity = 2000,
    private maxChars = Number.POSITIVE_INFINITY,
  ) {}

  get currentSeq(): number {
    return this.seq
  }

  get oldestSeq(): number {
    return this.buf[0]?.seq ?? 0
  }

  append(event: NormalizedEvent): LoggedEvent {
    const body = JSON.stringify(event)
    const type = miniappEventName(event.type)
    const renamed = type === event.type ? body : JSON.stringify({ ...event, type })
    const seq = ++this.seq
    const frame = eventFrame(seq, body)
    const entry = { seq, type: event.type, frame, miniappNamed: renamed === body ? frame : eventFrame(seq, renamed) }
    this.buf.push(entry)
    const chars = renamed === body ? body.length : body.length + renamed.length
    this.sizes.push(chars)
    this.chars += chars
    let drop = 0
    while (drop < this.buf.length - 1 && (this.buf.length - drop > this.capacity || this.chars > this.maxChars)) {
      this.chars -= this.sizes[drop++]!
    }
    if (drop > 0) {
      this.buf.splice(0, drop)
      this.sizes.splice(0, drop)
    }
    return entry
  }

  since(afterSeq: number, streamEpoch?: string): { events: LoggedEvent[]; resyncRequired: boolean } {
    if (streamEpoch !== undefined && streamEpoch !== this.streamEpoch) return { events: [], resyncRequired: true }
    if (afterSeq > 0 && streamEpoch === undefined) return { events: [], resyncRequired: true }
    if (afterSeq > this.seq) return { events: [], resyncRequired: true }
    if (afterSeq === this.seq) return { events: [], resyncRequired: false }
    if (this.buf.length === 0) return { events: [], resyncRequired: afterSeq < this.seq }
    if (afterSeq > 0 && afterSeq < this.oldestSeq - 1) return { events: [], resyncRequired: true }
    if (afterSeq === 0 && this.oldestSeq > 1) return { events: [], resyncRequired: true }
    return { events: this.buf.filter((e) => e.seq > afterSeq), resyncRequired: false }
  }
}
