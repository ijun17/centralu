import { isObj, tryParseJson } from '../kernel/json-value.js'
import type { Readable, Writable } from 'node:stream'
import { spawn as startProcess, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { PastHostRun } from '../os/port.js'
import type { Pty, PtyExit, PtyModule } from './pty-slot.js'
import { loadNodePty } from './terminal.js'

type BrokerEvent =
  | { ev: 'ready' }
  | { ev: 'spawned'; id: number; pid: number }
  | { ev: 'error'; id: number; message: string }
  | { ev: 'data'; id: number; data: string }
  | { ev: 'exit'; id: number; exitCode: number; signal: number | null; left: boolean }

export function parseBrokerEvent(line: string): BrokerEvent | null {
  const v = tryParseJson(line)
  if (!isObj(v)) return null
  const { ev, id } = v
  if (ev === 'ready') return { ev }
  if (typeof id !== 'number') return null
  if (ev === 'spawned') return typeof v.pid === 'number' ? { ev, id, pid: v.pid } : null
  if (ev === 'error') return typeof v.message === 'string' ? { ev, id, message: v.message } : null
  if (ev === 'data') return typeof v.data === 'string' ? { ev, id, data: v.data } : null
  if (ev === 'exit') {
    if (typeof v.exitCode !== 'number') return null
    return v.signal === null || typeof v.signal === 'number' ? { ev, id, exitCode: v.exitCode, signal: v.signal, left: v.left === true } : null
  }
  return null
}

export function brokerPath(): string {
  const path = fileURLToPath(new URL('./pty-broker.mjs', import.meta.url))
  if (!existsSync(path)) throw new Error(`terminal broker not found: ${path}`)
  return path
}

export class BrokerPty implements Pty {
  pid: number | undefined
  private dataCbs: ((d: string) => void)[] = []
  private exitCbs: ((e: PtyExit) => void)[] = []
  private ended = false
  private left = false

  constructor(
    private readonly broker: PtyBroker,
    readonly id: number,
  ) {}

  onData(cb: (d: string) => void): void {
    this.dataCbs.push(cb)
  }

  onExit(cb: (e: PtyExit) => void): void {
    this.exitCbs.push(cb)
  }

  write(data: string): void {
    if (!this.ended) this.broker.send({ op: 'write', id: this.id, data })
  }

  resize(cols: number, rows: number): void {
    if (!this.ended) this.broker.send({ op: 'resize', id: this.id, cols, rows })
  }

  kill(): void {
    if (!this.ended || this.left) this.broker.send({ op: 'kill', id: this.id })
  }

  spawned(pid: number): void {
    this.pid = pid
  }

  data(data: string): void {
    if (this.ended) return
    for (const cb of this.dataCbs) cb(data)
  }

  exited(exitCode: number, signal: number | null, left = false): void {
    if (this.ended) return
    this.ended = true
    this.left = left
    for (const cb of this.exitCbs) cb({ exitCode, left, ...(signal !== null ? { signal } : {}) })
  }

  failed(message: string): void {
    this.data(`\r\n\x1b[2mCould not start: ${message}\x1b[0m\r\n`)
    this.exited(1, null)
  }
}

export class PtyBroker {
  private readonly ptys = new Map<number, BrokerPty>()
  private readonly runs = new Map<number, { started: (pid: number) => void; ended: (code: number) => void; failed: (why: Error) => void }>()
  private next = 1
  private gone: string | null = null

  private constructor(
    private readonly child: ChildProcess,
    private readonly stdin: Writable,
    stdout: Readable,
    stderr: Readable,
  ) {
    const lines = createInterface({ input: stdout })
    lines.on('line', (line) => this.receive(line))
    stderr.on('data', (d: Buffer) => process.stderr.write(d))
    child.once('error', (e) => this.end(`the terminal service could not start: ${e.message}`))
    child.once('exit', (code) => this.end(`the terminal service ended (${code})`))
    stdin.on('error', () => {})
  }

  static start(script: string = brokerPath()): PtyBroker {
    const child = startProcess(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const { stdin, stdout, stderr } = child
    if (!stdin || !stdout || !stderr) {
      child.kill()
      throw new Error('the terminal service started without its pipes')
    }
    return new PtyBroker(child, stdin, stdout, stderr)
  }

  get alive(): boolean {
    return this.gone === null
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  spawn(file: string, args: string[] | string, opts: { cwd: string; env: Record<string, string | undefined>; cols: number; rows: number }): BrokerPty {
    const id = this.next++
    const p = new BrokerPty(this, id)
    this.ptys.set(id, p)
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(opts.env)) if (typeof v === 'string') env[k] = v
    this.send({ op: 'spawn', id, file, args, cwd: opts.cwd, env, cols: opts.cols, rows: opts.rows })
    return p
  }

  send(message: Record<string, unknown>): void {
    if (this.gone) return
    this.stdin.write(`${JSON.stringify(message)}\n`)
  }

  openUrl(url: string): boolean {
    if (this.gone || !/^https:\/\//i.test(url)) return false
    this.send({ op: 'open', url })
    return true
  }

  runPastHost(r: PastHostRun): Promise<number | null> {
    if (this.gone) return Promise.reject(new Error(this.gone))
    const id = this.next++
    return new Promise((ended, failed) => {
      this.runs.set(id, { started: r.started, ended, failed })
      this.send({ op: 'run', id, command: r.launch.command, args: r.launch.args, cwd: r.cwd, env: r.env, out: r.out, err: r.err })
    })
  }

  close(): void {
    this.stdin.end()
  }

  private receive(line: string): void {
    const e = parseBrokerEvent(line)
    if (!e) return
    if (e.ev === 'ready') return
    const run = this.runs.get(e.id)
    if (run) {
      if (e.ev === 'spawned') return run.started(e.pid)
      this.runs.delete(e.id)
      if (e.ev === 'exit') run.ended(e.exitCode)
      else if (e.ev === 'error') run.failed(new Error(e.message))
      return
    }
    const p = this.ptys.get(e.id)
    if (!p) return
    if (e.ev === 'spawned') p.spawned(e.pid)
    else if (e.ev === 'data') p.data(e.data)
    else if (e.ev === 'error') {
      this.ptys.delete(e.id)
      p.failed(e.message)
    } else if (e.ev === 'exit') {
      this.ptys.delete(e.id)
      p.exited(e.exitCode, e.signal, e.left)
    }
  }

  private end(reason: string): void {
    if (this.gone) return
    this.gone = reason
    console.error(`[agent-host] ${reason}; new terminals start in the host`)
    for (const p of this.ptys.values()) p.failed(reason)
    this.ptys.clear()
    for (const r of this.runs.values()) r.failed(new Error(reason))
    this.runs.clear()
  }
}

export function openForPerson(broker: PtyBroker, url: string, inHost: (url: string) => void = openInHost): void {
  if (broker.openUrl(url)) return
  console.error('[agent-host] the terminal service is gone; an address for the person opens in the host')
  inHost(url)
}

export function personOpener(broker: PtyBroker | null): { openUrl?: (url: string) => void } {
  return broker ? { openUrl: (url) => openForPerson(broker, url) } : {}
}

function openInHost(url: string): void {
  try {
    const child = startProcess('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {}
}


function stringEnv(env: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) if (typeof value === 'string') out[name] = value
  return out
}

export function brokerPtyModule(broker: PtyBroker, fallback: () => PtyModule = loadNodePty): PtyModule {
  return {
    spawn(file: string, args: string[] | string, opts: Record<string, unknown>): Pty {
      if (!broker.alive) return fallback().spawn(file, args, opts)
      return broker.spawn(file, args, {
        cwd: typeof opts.cwd === 'string' ? opts.cwd : process.cwd(),
        env: isObj(opts.env) ? stringEnv(opts.env) : process.env,
        cols: Number(opts.cols) || 80,
        rows: Number(opts.rows) || 24,
      })
    },
  }
}
