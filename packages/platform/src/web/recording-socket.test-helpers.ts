/** A socket that records what the window sends, and has answered the handshake */
export class RecordingSocket {
  static last: RecordingSocket | null = null
  readyState = 0
  sent: { id?: string; method?: string }[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    RecordingSocket.last = this
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { id?: string; method?: string })
  }
  close(): void {
    this.readyState = 3
  }
  ready(): void {
    this.readyState = 1
    this.onopen?.()
    this.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0, streamEpoch: 'e' })
  }
  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
  }
  /** Answers the last call as a host answers a method it does not have */
  unknown(): void {
    const call = this.sent.at(-1)!
    this.receive({ kind: 'res', id: call.id, ok: false, error: { code: 'internal', message: `Unknown method: ${call.method}. This Centralu host does not have it; the window may be from another build.`, retryable: false } })
  }
}
