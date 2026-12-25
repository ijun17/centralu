import { ProtocolError } from '@modelcontextprotocol/client'
import { bytesText } from '../../kernel/bytes-text.js'
import { Tail } from '../../kernel/stream-text.js'

const MIB = 1024 * 1024
export const ANSWER_LIMIT_BYTES = 32 * MIB
export const SKIP_LIMIT_BYTES = 512 * MIB
export const ANSWER_LIMIT = bytesText(ANSWER_LIMIT_BYTES)

const OVER_LIMIT = `over ${ANSWER_LIMIT}, the most one answer may hold`
const ANSWER_TOO_LARGE = { code: -32050, message: `The answer is ${OVER_LIMIT}.` }
const KEPT_BYTES = 200

const ID = String.raw`(-?\d+|"(?:[^"\\]|\\.)*")`
const VERSION = String.raw`"jsonrpc"\s*:\s*"[^"]*"`
const ANSWER_START = new RegExp(String.raw`^\s*\{\s*(?:(?:${VERSION}|"id"\s*:\s*${ID})\s*,\s*)*"(?:result|error)"\s*:`)
const ID_MEMBER = new RegExp(String.raw`"id"\s*:\s*${ID}`)
const ID_AT_END = new RegExp(String.raw`,\s*"id"\s*:\s*${ID}\s*(?:,\s*${VERSION}\s*)?\}\s*$`)

export const toolAnswerTooLarge = (tool: string) => `${tool} ran, but its answer was ${OVER_LIMIT}, so the answer was dropped. Ask for less at a time.`
export const resourceTooLarge = (uri: string) => `${uri} is ${OVER_LIMIT}.`

export const isTooLarge = (err: unknown): boolean => err instanceof ProtocolError && err.code === ANSWER_TOO_LARGE.code && err.message === ANSWER_TOO_LARGE.message

export class OutputLine {
  private bytes = 0
  private chunks: Buffer[] = []
  private head = Buffer.alloc(0)
  private readonly tail = new Tail(KEPT_BYTES)

  add(chunk: Buffer): void {
    this.bytes += chunk.length
    if (this.head.length < KEPT_BYTES) this.head = Buffer.concat([this.head, chunk.subarray(0, KEPT_BYTES - this.head.length)])
    this.tail.push(chunk.subarray(-KEPT_BYTES))
    if (this.tooLong) this.chunks = []
    else this.chunks.push(chunk)
  }

  get text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  get start(): string {
    return this.head.toString('utf8')
  }

  get tooLong(): boolean {
    return this.bytes > ANSWER_LIMIT_BYTES
  }

  get hopeless(): boolean {
    return this.tooLong && (this.bytes > SKIP_LIMIT_BYTES || !ANSWER_START.test(this.start))
  }

  refusal(): string | null {
    const id = ID_MEMBER.exec(ANSWER_START.exec(this.start)?.[0] ?? '')?.[1] ?? ID_AT_END.exec(this.tail.text)?.[1]
    return id === undefined ? null : `{"jsonrpc":"2.0","id":${id},"error":${JSON.stringify(ANSWER_TOO_LARGE)}}`
  }
}
