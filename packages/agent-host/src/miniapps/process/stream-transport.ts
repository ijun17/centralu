import type { Readable, Writable } from 'node:stream'
import { deserializeMessage, serializeMessage, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import { ANSWER_LIMIT, OutputLine } from './large-answer.js'

export class StreamTransport implements Transport {
  readonly pid: number | null
  readonly stderr = null
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private closed = false
  private line = new OutputLine()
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
      for (let rest = chunk; rest.length > 0 && !this.closed; ) {
        const end = rest.indexOf(0x0a)
        const part = end < 0 ? rest : rest.subarray(0, end + 1)
        rest = rest.subarray(part.length)
        this.take(part, end >= 0)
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

  private take(chunk: Buffer, endsLine: boolean): void {
    const line = this.line
    line.add(chunk)
    if (line.hopeless) return this.breakOff()
    if (!endsLine) return
    const text = line.tooLong ? line.refusal() : line.text
    const message = text === null ? null : this.read(text)
    if (line.tooLong && !message) return this.breakOff()
    this.line = new OutputLine()
    if (message) this.onmessage?.(message)
  }

  private read(line: string): JSONRPCMessage | null {
    try {
      return deserializeMessage(line)
    } catch (e) {
      if (!(e instanceof SyntaxError)) this.onerror?.(e as Error)
      return null
    }
  }

  private breakOff(): void {
    const why = `its output passed the ${ANSWER_LIMIT} a line may take with no newline, so its connection was closed. The line starts: ${JSON.stringify(this.line.start)}`
    this.onBroken?.(why)
    this.onerror?.(new Error(why))
    void this.close()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }
}
