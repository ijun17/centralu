import type { Readable, Writable } from 'node:stream'
import { ReadBuffer, serializeMessage, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import { errorMessage } from '@cc/protocol'

/** How much of an oversized line its log quotes */
const LINE_HEAD_BYTES = 200
/** What the SDK's `ReadBuffer` holds at most before it throws, as the log says it */
const READ_CEILING = '10 MiB'

/**
 * An MCP transport over a pair of streams: newline-delimited JSON, as the stdio binding (M4 A-3, spikes S-4 and S-5). Not the SDK's
 * `StdioClientTransport` (measured in the spikes), for two reasons:
 *   1. It **spawns its own child**, and the child needs an extra pipe besides stdio (fd 3, for the broker), so spawning is our job.
 *   2. Working out the spec generation **starts the app twice** (a sibling process for the probe, then the real one; in S-4 a 2025-generation
 *      server started two processes for one connection): this transport probes over the same connection, as the SDK does for a stdio-shaped
 *      transport with no `_dispose` ("probing in place").
 * `pid` and `stderr` **must exist though nothing reads them**: the v2 client tells a stdio-shaped transport by these two properties
 * (`detectProbeTransportKind`). Without them it is treated as HTTP, and a 2025-generation server that does not answer the probe is
 * disconnected as a "failure" instead of falling back to initialize as an old server (S-5 probe-classify: the SDK transport gives
 * `REQUEST_TIMEOUT`, this one connects as legacy).
 */
export class StreamTransport implements Transport {
  readonly pid: number | null
  readonly stderr = null
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private buf = new ReadBuffer()
  private closed = false
  /** The first bytes of the line not ended yet, for naming what an app wrote when that line grows past what is read (#2680) */
  private lineHead = Buffer.alloc(0)
  private readonly onBroken: ((why: string) => void) | undefined

  /** `onBroken`: the app broke the connection (a line past the read buffer's ceiling): what it wrote, for its log; the transport is closed */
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
        /*
         * The SDK's buffer throws past 10 MiB with no newline. Thrown here, in a stream's handler, it ended the host and every
         * session (#2680): it is this one app's connection failing instead, closed and said, and the app's failure path goes on
         */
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
          // Do not drop the connection over one malformed line — this happens when an app mixes
          // logging into stdout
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
    // If the app dies first, the write side throws EPIPE — leaving it unhandled turns into an
    // unhandled exception in the host
    this.writable.on('error', (e) => this.onerror?.(e))
  }

  send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) return Promise.reject(new Error('app connection closed'))
    return new Promise((resolve, reject) => {
      this.writable.write(serializeMessage(message), (err) => (err ? reject(err) : resolve()))
    })
  }

  /** Keeps the first `LINE_HEAD_BYTES` of the line `chunk` leaves unended */
  private noteLineHead(chunk: Buffer): void {
    const end = chunk.lastIndexOf(0x0a)
    const rest = end < 0 ? chunk : chunk.subarray(end + 1)
    const kept = end < 0 ? this.lineHead : Buffer.alloc(0)
    if (end >= 0 || kept.length < LINE_HEAD_BYTES) this.lineHead = Buffer.concat([kept, rest.subarray(0, LINE_HEAD_BYTES - kept.length)])
  }

  /** Closes only our own state. Closing the pipes is the shutdown rule's job (AppProcess.stop). */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }
}
