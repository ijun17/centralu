import type { Readable } from 'node:stream'
import { bridgeToken } from './bridge-token.js'
import { sessionToken } from './session-token.js'
import { lineSplitter } from './json-lines.js'
import { isObj, tryParseJson } from '../kernel/json-value.js'

export function bridgeAddress(
  port: number | undefined,
  hostToken: string,
  sessionId: string,
): { url: string; token: string; credential: string } | null {
  if (!port) return null
  return { url: `ws://127.0.0.1:${port}`, token: bridgeToken(hostToken, sessionId), credential: sessionToken(hostToken, sessionId) }
}

const MAX_LINE = 64 * 1024

export type ControlMessage = { op: string; forUpdate?: boolean; cancelled?: boolean }

export class ControlChannel {
  private handlers = new Map<string, (m: ControlMessage) => void>()
  private early = new Map<string, ControlMessage>()

  constructor(input: Readable) {
    const lines = lineSplitter((line) => {
      const l = line.trim()
      if (l) this.dispatch(l)
    }, { maxLine: MAX_LINE })
    input.on('data', (chunk: string | Buffer) => lines.push(chunk))
    input.resume()
  }

  on(op: string, handler: (m: ControlMessage) => void): void {
    this.handlers.set(op, handler)
    const early = this.early.get(op)
    this.early.delete(op)
    if (early) handler(early)
  }

  private dispatch(line: string): void {
    const msg = tryParseJson(line)
    if (!isObj(msg) || typeof msg.op !== 'string') return
    const m: ControlMessage = {
      op: msg.op,
      ...(typeof msg.forUpdate === 'boolean' ? { forUpdate: msg.forUpdate } : {}),
      ...(typeof msg.cancelled === 'boolean' ? { cancelled: msg.cancelled } : {}),
    }
    const handler = this.handlers.get(m.op)
    if (handler) handler(m)
    else this.early.set(m.op, m)
  }
}
