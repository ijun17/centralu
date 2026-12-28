import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import type { AgentProcess } from '../contract.js'
import { logToolStderr, stopToolProcess } from '../core/tool-process.js'
import { PendingRequests, type Answered } from '@cc/common'
import { lineSplitter } from '../../transport/json-lines.js'

export type RpcId = string | number

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

export const METHOD_NOT_FOUND = -32601
export const AUTH_REQUIRED = -32000

export type AcpConnectionHandlers = {
  onNotification(method: string, params: unknown): void
  onRequest(id: RpcId, method: string, params: unknown): Promise<unknown>
  onExit(code: number | null, expected: boolean): void
  onStrayResponse?(id: RpcId, result: unknown, error: RpcError | null): void
  onStderrLine?(line: string): void
}

const FRAME = z.looseObject({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
})

export const NO_TIMEOUT_MS = 2 ** 31 - 1

export class AcpConnection {
  private nextId = 1
  private readonly pending = new PendingRequests()
  private closed = false
  private finished = false

  constructor(
    private readonly proc: AgentProcess,
    private readonly handlers: AcpConnectionHandlers,
    private readonly label: string,
    stderrLine?: (line: string) => string | null,
  ) {
    proc.on('error', (err) => this.finish(null, new Error(`${label} failed to start: ${err.message}`)))
    proc.stdin.on('error', () => {})
    const lines = lineSplitter((line) => this.onLine(line))
    proc.stdout.on('data', (chunk: Buffer | string) => lines.push(chunk))
    logToolStderr(proc, label, stderrLine)
    if (handlers.onStderrLine) {
      const errors = lineSplitter((line) => handlers.onStderrLine?.(line))
      proc.stderr?.on('data', (chunk: Buffer | string) => errors.push(chunk))
    }
    proc.on('exit', (code) => this.finish(code, null))
  }

  private finish(code: number | null, startError: Error | null): void {
    if (this.finished) return
    this.finished = true
    const expected = this.closed && !startError
    this.closed = true
    this.pending.rejectAll(startError ?? new Error(expected ? `request cancelled while closing ${this.label}` : `${this.label} exited`))
    this.handlers.onExit(code, expected)
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      console.error(`[${this.label}] non-JSON output:`, line.slice(0, 200))
      return
    }
    const parsed = FRAME.safeParse(raw)
    if (!parsed.success) {
      console.error(`[${this.label}] a frame that is not a JSON-RPC message:`, line.slice(0, 200))
      return
    }
    const msg = parsed.data
    const id = msg.id ?? undefined
    if (id !== undefined && msg.method === undefined) {
      const error = msg.error ? new RpcError(msg.error.code, msg.error.message, msg.error.data) : null
      const settled = error ? this.pending.reject(id, error) : this.pending.resolve(id, msg.result)
      if (!settled) this.handlers.onStrayResponse?.(id, msg.result, error)
      return
    }
    if (id !== undefined && msg.method !== undefined) {
      void this.answer(id, msg.method, msg.params)
      return
    }
    if (msg.method !== undefined) this.handlers.onNotification(msg.method, msg.params)
  }

  private async answer(id: RpcId, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.handlers.onRequest(id, method, params)
      this.write({ jsonrpc: '2.0', id, result: result ?? null })
    } catch (err) {
      const e = err instanceof RpcError ? err : new RpcError(-32603, errorMessage(err))
      this.write({ jsonrpc: '2.0', id, error: { code: e.code, message: e.message, ...(e.data === undefined ? {} : { data: e.data }) } })
    }
  }

  request(method: string, params: unknown, timeoutMs = 120_000): Promise<unknown> {
    return new Promise((resolve, reject) => this.ask(method, params, timeoutMs, { resolve, reject }))
  }

  ask(method: string, params: unknown, timeoutMs: number, answered: Answered): void {
    if (this.closed) return answered.reject(new Error(`${this.label} has already exited`))
    const id = String(this.nextId++)
    this.pending.hold(id, timeoutMs, `No response for ${method}`, answered)
    this.write({ jsonrpc: '2.0', id, method, params })
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  get isClosed(): boolean {
    return this.closed
  }

  stderrTail(): string {
    return this.proc.stderrTail?.() ?? ''
  }

  private write(obj: unknown): void {
    if (this.closed) return
    const line = JSON.stringify(obj)
    this.proc.stdin.write(line + '\n')
  }

  failPending(error: Error): void {
    this.pending.rejectAll(error)
  }

  close(): void {
    this.closed = true
  }

  async dispose(graceMs = 2000): Promise<void> {
    if (this.closed) return
    this.closed = true
    await stopToolProcess(this.proc, { graceMs, exited: this.finished })
  }

}
