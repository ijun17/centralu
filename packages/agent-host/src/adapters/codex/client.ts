import { z } from 'zod'
import { codexLaunch } from './native.js'
import { toolCommand } from '../../tool-launch.js'
import { errnoCode } from '../../os/errors.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { logToolStderr, startToolProcess, stopToolProcess } from '../core/tool-process.js'
import { PendingRequests } from '@cc/common'
import { lineSplitter } from '../../transport/json-lines.js'

export type ServerNotification = { method: string; params?: unknown }
export type ServerRequest = { id: number | string; method: string; params?: unknown }

export type CodexClientHandlers = {
  onNotification: (n: ServerNotification) => void
  onServerRequest: (r: ServerRequest) => void
  onExit: (code: number | null, expected: boolean) => void
}

const RPC_FRAME = z.looseObject({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})

export class CodexClient {
  private proc: AgentProcess
  private nextId = 1
  private pending = new PendingRequests()
  private closed = false
  private finished = false
  private readonly log: (what: string, line: string) => void

  constructor(
    private handlers: CodexClientHandlers,
    opts: {
      command?: string
      args?: string[]
      cwd?: string
      spawn?: (spec: AgentSpawnSpec) => AgentProcess
      sessionId?: string
      env?: Record<string, string>
      quiet?: boolean
    } = {},
  ) {
    this.log = opts.quiet ? () => {} : (what, line) => console.error(`[codex] ${what}:`, line.slice(0, 200))
    const launch = codexLaunch(opts.command ?? toolCommand('codex'))
    this.proc = startToolProcess(
      { command: launch.command, args: [...launch.args, ...(opts.args ?? ['app-server'])], ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), env: { ...launch.env(process.env), ...opts.env } },
      { ...(opts.sessionId ? { sessionId: opts.sessionId } : {}), ...(opts.spawn ? { spawn: opts.spawn } : {}) },
    )

    this.proc.on('error', (err) => {
      if (this.finished) return
      this.finished = true
      this.closed = true
      this.pending.rejectAll(new Error(`codex app-server failed to start: ${errnoCode(err) === 'ENOENT' ? 'codex CLI not found' : err.message}`))
      this.handlers.onExit(null, false)
    })
    this.proc.stdin.on('error', () => {})

    const lines = lineSplitter((line) => this.onLine(line))
    this.proc.stdout.on('data', (chunk: Buffer | string) => lines.push(chunk))
    if (!opts.quiet) logToolStderr(this.proc, 'codex')
    this.proc.on('exit', (code) => {
      if (this.finished) return
      this.finished = true
      const unexpected = !this.closed
      this.closed = true
      this.pending.rejectAll(new Error(unexpected ? 'codex app-server exited' : 'request cancelled while closing the codex connection'))
      this.handlers.onExit(code, !unexpected)
    })
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      if (line.startsWith('{')) {
        this.pending.rejectAll(new Error(`codex sent a frame this client could not parse (${line.length.toLocaleString()} bytes) — a waiting reply may have been destroyed`))
      }
      this.log('non-JSON output', line)
      return
    }
    const frame = RPC_FRAME.safeParse(raw)
    if (!frame.success) {
      this.log('a frame that is not a JSON-RPC message', line)
      return
    }
    const msg = frame.data
    const id = msg.id ?? undefined
    if (id !== undefined && msg.method === undefined) {
      if (msg.error) this.pending.reject(id, new Error(JSON.stringify(msg.error)))
      else this.pending.resolve(id, msg.result)
      return
    }
    if (id !== undefined && typeof msg.method === 'string') {
      this.handlers.onServerRequest({ id, method: msg.method, params: msg.params })
      return
    }
    if (typeof msg.method === 'string') {
      this.handlers.onNotification({ method: msg.method, params: msg.params })
    }
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('codex app-server has already exited'))
    const id = String(this.nextId++)
    this.write({ id, method, params })
    return this.pending.wait(id, timeoutMs, `No response for ${method}`) as Promise<T>
  }

  stderrTail(): string {
    return this.proc.stderrTail?.() ?? ''
  }

  notify(method: string, params?: unknown): void {
    this.write({ method, params })
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result })
  }

  refuse(id: number | string, method: string): void {
    this.write({ id, error: { code: -32601, message: `Method not found: ${method}` } })
  }

  private write(obj: unknown): void {
    if (this.closed) return
    this.proc.stdin.write(JSON.stringify(obj) + '\n')
  }

  readonly noteTree = (): void => void this.proc.noteTree?.(true)

  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await stopToolProcess(this.proc, { exited: this.finished, heldOnly: true })
  }

}
