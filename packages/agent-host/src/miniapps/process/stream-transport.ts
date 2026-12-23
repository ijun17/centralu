import type { Readable, Writable } from 'node:stream'
import { ReadBuffer, serializeMessage, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import { errorMessage } from '@cc/protocol'

const LINE_HEAD_BYTES = 200
const READ_CEILING = '10 MiB'

export class StreamTransport implements Transport {
  readonly pid: number | null
  readonly stderr = null
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private buf = new ReadBuffer()
  private closed = false
  private lineHead = Buffer.alloc(0)
  private readonly onBroken: ((why: string) => void) | undefined

  constructor(
    private readable: Readable,
    private writable: Writable,
    opts: { pid?: number | null; onBroken?: (why: string) => void } = {},
  ) {
    this.pid = opts.pid ?? null
    this.onBroken = opts.onBroken
  }

  async start(): Promise<void> {
    this.readable.on('data', (chunk: Buffer) => {
      if (this.closed) return
      this.noteLineHead(chunk)
      try {
        this.buf.append(chunk)
      } catch (e) {
        const why = `its output passed the ${READ_CEILING} a line may take with no newline, so its connection was closed. The line starts: ${JSON.stringify(this.lineHead.toString('utf8'))}`
        this.onBroken?.(why)
        this.onerror?.(new Error(`${why} (${errorMessage(e)})`))
        void this.close()
        return
      }
      for (;;) {
        let msg: JSONRPCMessage | null
        try {
          msg = this.buf.readMessage()
        } catch (e) {
          this.onerror?.(e as Error)
          continue
        }
        if (msg === null) break
        this.onmessage?.(msg)
      }
    })
    this.readable.on('error', (e) => this.onerror?.(e))
    this.readable.on('end', () => void this.close())
    this.readable.on('close', () => void this.close())
    this.writable.on('error', (e) => this.onerror?.(e))
  }

  send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) return Promise.reject(new Error('mini app connection closed'))
    return new Promise((resolve, reject) => {
      this.writable.write(serializeMessage(message), (err) => (err ? reject(err) : resolve()))
    })
  }

  private noteLineHead(chunk: Buffer): void {
    const end = chunk.lastIndexOf(0x0a)
    const rest = end < 0 ? chunk : chunk.subarray(end + 1)
    const kept = end < 0 ? this.lineHead : Buffer.alloc(0)
    if (end >= 0 || kept.length < LINE_HEAD_BYTES) this.lineHead = Buffer.concat([kept, rest.subarray(0, LINE_HEAD_BYTES - kept.length)])
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }
}
