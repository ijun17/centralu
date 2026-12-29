import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { AgentProcess } from '../contract.js'

export type Answer = { result: unknown } | { error: { code: number; message: string; data?: unknown } } | { hold: true }

export type PeerScript = (method: string, params: Record<string, unknown>, peer: FakeAcpPeer) => Answer | Promise<Answer>

const idOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

export class FakeAcpPeer extends EventEmitter implements AgentProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = 4343
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  readonly received: Record<string, unknown>[] = []
  private held: { method: string; line: string; reply(a: Answer): void }[] = []
  private readonly answers = new Map<string, (v: unknown) => void>()
  private nextId = 0
  private buffer = ''
  private ended = false
  private errText = ''
  private readonly sent: ((m: Record<string, unknown>) => void)[] = []

  constructor(private readonly script: PeerScript) {
    super()
    this.stdin.on('data', (d: Buffer) => {
      this.buffer += String(d)
      let n
      while ((n = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, n)
        this.buffer = this.buffer.slice(n + 1)
        if (line.trim()) void this.receive(JSON.parse(line) as Record<string, unknown>)
      }
    })
    this.stdin.on('finish', () => this.exit(0))
    this.stderr.on('data', (d: Buffer) => (this.errText += String(d)))
  }

  stderrTail(): string {
    return this.errText
  }

  methods(): string[] {
    return this.received.flatMap((m) => (typeof m.method === 'string' ? [m.method] : []))
  }

  next(pick: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
    const seen = this.received.find(pick)
    if (seen) return Promise.resolve(seen)
    return new Promise((resolve) => {
      const check = (m: Record<string, unknown>) => {
        if (!pick(m)) return
        this.sent.splice(this.sent.indexOf(check), 1)
        resolve(m)
      }
      this.sent.push(check)
    })
  }

  private async receive(m: Record<string, unknown>): Promise<void> {
    this.received.push(m)
    for (const f of [...this.sent]) f(m)
    if (m.method === undefined && m.id !== undefined) {
      this.answers.get(idOf(m.id))?.(m.result ?? m.error)
      return
    }
    if (typeof m.method !== 'string') return
    const answer = await this.script(m.method, (m.params ?? {}) as Record<string, unknown>, this)
    if (m.id === undefined) return
    if ('hold' in answer) {
      this.held.push({ method: m.method, line: JSON.stringify(m), reply: (a) => this.reply(m.id, a) })
      return
    }
    this.reply(m.id, answer)
  }

  release(method: string, answer: Answer, holding = ''): void {
    const letGo = this.held.filter((h) => h.method === method && h.line.includes(holding))
    this.held = this.held.filter((h) => !letGo.includes(h))
    for (const h of letGo) h.reply(answer)
  }

  private reply(id: unknown, a: Answer): void {
    if ('hold' in a) return
    this.write({ jsonrpc: '2.0', id, ...a })
  }

  update(sessionId: string, update: Record<string, unknown>): void {
    this.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
  }

  ask(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.answers.set(String(id), resolve)
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  write(m: Record<string, unknown>): void {
    if (!this.ended) this.stdout.write(`${JSON.stringify(m)}\n`)
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.ended) return
    this.ended = true
    this.stdout.end()
    setImmediate(() => {
      this.exitCode = code
      this.signalCode = signal
      this.emit('exit', code, signal)
    })
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed = true
    this.exit(null, signal)
    return true
  }
}

export const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, promptCapabilities: { image: false }, sessionCapabilities: {} },
  agentInfo: { name: 'fake', version: '0.0.1' },
}
