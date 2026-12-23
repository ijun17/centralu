import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { Socket } from 'node:net'
import { dirname } from 'node:path'
import { Client, type PriorDiscovery, type Tool } from '@modelcontextprotocol/client'
import { CLIENT_INFO } from '@cc/protocol'
import { KILL_GRACE_MS, hasProcessGroups, stopTree } from '../../os/kill-tree.js'
import { killHandle, spawnGrouped, sweepLeftovers, type GroupedChild } from '../../dev-services/grouped-child.js'
import { RollingFile } from '../../log-file.js'
import { LineTail, lineSplitter, type LineSplitter } from '../../kernel/stream-text.js'
import { ExitAfterDrain } from '../../exit-after-drain.js'
import { resolveCommand, type ToolLaunch } from '../../tool-launch.js'
import type { Redact } from './secrets.js'
import { StreamTransport } from './stream-transport.js'

export type SpawnSpec = {
  command: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  logPath: string
  logMaxBytes: number
  redact: Redact
  prior?: PriorDiscovery
  probeTimeoutMs: number
  connectTimeoutMs: number
  exitWaitMs: number
  serveFd3?: (fd3: Socket, note: (line: string) => void) => () => void
  onSpawn?: (proc: MiniappProcess) => void
}

const EXIT_AFTER_CLOSE_MS = 150

export const EXIT_WAIT_MS = 30_000

export type ExitInfo = { code: number | null; signal: string | null; error: string | null }

export class MiniappStartError extends Error {
  constructor(
    message: string,
    readonly head: string,
    readonly stderr: string[],
  ) {
    super(message)
  }
}

export class MiniappProcess {
  readonly startedAt = Date.now()
  readonly client: Client
  tools: Tool[] = []
  exit: ExitInfo | null = null
  onUnexpectedExit?: (reason: string) => void
  stoppedFor: string | null = null

  private stopping: Promise<void> | null = null
  private leftovers: Promise<void> | null = null
  private exitWaiters: (() => void)[] = []
  private closeFd3Server: (() => void) | null = null

  private constructor(
    readonly child: ChildProcess,
    readonly fd3: Socket | null,
    readonly log: MiniappLog,
    probeTimeoutMs: number,
    private readonly started: GroupedChild,
  ) {
    this.client = new Client(
      { name: CLIENT_INFO.name, version: CLIENT_INFO.version },
      { versionNegotiation: { mode: 'auto', probe: { timeoutMs: probeTimeoutMs } }, capabilities: {} },
    )
    const settle = (info: ExitInfo) => {
      if (this.exit) return
      this.exit = info
      const finish = () => {
        this.log.flush()
        this.log.note(`exited (${describeExit(info)})`)
        for (const w of this.exitWaiters.splice(0)) w()
        if (!this.stopping) this.onUnexpectedExit?.(this.reason(`exited (${describeExit(info)})`))
      }
      const report = new ExitAfterDrain(finish, EXIT_AFTER_CLOSE_MS)
      child.once('close', () => report.drained())
      report.exited()
    }
    child.once('exit', (code, signal) => settle({ code, signal, error: null }))
    child.once('error', (e) => settle({ code: null, signal: null, error: e.message }))
    child.stderr?.on('data', (chunk: Buffer) => this.log.stderr(chunk))
    child.stdin?.on('error', () => {})
    fd3?.on('error', () => {})
  }

  static async start(spec: SpawnSpec): Promise<MiniappProcess> {
    const log = new MiniappLog(spec.logPath, spec.logMaxBytes, spec.redact)
    log.note(`starting: ${spec.command} ${spec.args.join(' ')}`)
    let launch: ToolLaunch = { command: spec.command, args: [] }
    let started: ReturnType<typeof spawnGrouped>
    try {
      launch = resolveCommand(spec.command, spec.env, undefined, spec.cwd)
      started = spawnGrouped(launch.command, [...launch.args, ...spec.args], {
        cwd: spec.cwd,
        env: withUtf8Python(spec.env),
        stdio: ['pipe', 'pipe', 'pipe', 'overlapped'],
      })
    } catch (e) {
      const shim = /\.(cmd|bat)$/i.test(launch.command) ? ' (a .cmd or .bat that is not a package manager shim needs a shell: name the program it starts)' : ''
      const head = spec.redact(`could not run ${launch.command}: ${(e as Error).message}${shim}`)
      log.note(head)
      log.close()
      throw new MiniappStartError(head, head, [])
    }
    const { child } = started
    const proc = new MiniappProcess(child, (child.stdio[3] as Socket | undefined) ?? null, log, spec.probeTimeoutMs, started)
    if (proc.fd3 && spec.serveFd3) proc.closeFd3Server = spec.serveFd3(proc.fd3, (line) => log.note(line))
    spec.onSpawn?.(proc)
    try {
      await proc.connect(spec)
      log.note(`ready: pid ${child.pid} era ${proc.client.getProtocolEra()} (${proc.client.getNegotiatedProtocolVersion()})${spec.prior ? ' via cached verdict' : ''}`)
      return proc
    } catch (e) {
      await proc.waitExit(spec.exitWaitMs)
      const head = proc.exit ? `exited before it was ready (${describeExit(proc.exit)})` : spec.redact((e as Error).message)
      const reason = proc.reason(head)
      const stderr = proc.log.tailLines()
      await proc.stop(0)
      throw new MiniappStartError(reason, head, stderr)
    }
  }

  verdict(): PriorDiscovery | undefined {
    const era = this.client.getProtocolEra()
    if (era === 'modern') {
      const discover = this.client.getDiscoverResult()
      return discover ? { kind: 'modern', discover } : undefined
    }
    return era === 'legacy' ? { kind: 'legacy' } : undefined
  }

  get alive(): boolean {
    return this.exit === null
  }

  stop(graceMs: number, opts: { awaitKill?: boolean; awaitTree?: boolean } = {}): Promise<void> {
    if (this.stopping) return opts.awaitTree ? this.stopping.then(() => this.leftovers ?? undefined) : this.stopping
    this.stopping = (async () => {
      void this.client.close().catch(() => {})
      this.closeFd3Server?.()
      this.child.stdin?.end()
      this.fd3?.end()
      if (this.alive && !(await this.waitExit(graceMs))) {
        this.log.note(`did not exit within ${graceMs}ms of stdin and fd 3 closing — stopping the process tree`)
        stopTree(killHandle(this.child), KILL_GRACE_MS, () => this.alive)
        if (opts.awaitKill !== false) await this.waitExit(KILL_GRACE_MS + 1000)
      } else if (hasProcessGroups()) {
        void this.collectLeftovers()
      }
      this.fd3?.destroy()
      const leftovers = this.waitExit(EXIT_WAIT_MS).then(async (exited) => {
        if (!exited) this.log.note(`still running ${EXIT_WAIT_MS}ms after it was stopped — going on without its exit`)
        else if (!hasProcessGroups()) await this.collectLeftovers()
      })
      this.leftovers = leftovers
      if (opts.awaitTree) await leftovers
      void leftovers.finally(() => this.log.close())
    })()
    return this.stopping
  }

  reason(head: string): string {
    const tail = this.log.tail()
    return tail ? `${head}\n--- stderr (last lines) ---\n${tail}` : head
  }

  private async connect(spec: SpawnSpec): Promise<void> {
    const { stdout, stdin } = this.child
    if (!stdout || !stdin) throw new Error('the mini app process has no stdio pipes')
    const died = new Promise<never>((_, reject) => {
      this.exitWaiters.push(() => reject(new Error(`exited before it was ready (${describeExit(this.exit!)})`)))
    })
    died.catch(() => {})
    const onBroken = (why: string) => {
      this.log.note(why)
      if (!this.stopping) this.onUnexpectedExit?.(this.reason(why))
    }
    const transport = new StreamTransport(stdout, stdin, { pid: this.child.pid ?? null, onBroken })
    const opts = { timeout: spec.connectTimeoutMs }
    await Promise.race([this.client.connect(transport, spec.prior ? { ...opts, prior: spec.prior } : opts), died])
    const listed = await Promise.race([this.client.listTools(undefined, opts), died])
    this.tools = listed.tools
  }

  private waitExit(ms: number): Promise<boolean> {
    if (!this.alive) return Promise.resolve(true)
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), ms)
      t.unref()
      this.exitWaiters.push(() => {
        clearTimeout(t)
        resolve(true)
      })
    })
  }

  private async collectLeftovers(): Promise<void> {
    const ended = await sweepLeftovers(this.started)
    if (ended.length > 0) this.log.note(`ended ${ended.length} process(es) it left running: ${ended.join(', ')}`)
  }
}

function withUtf8Python(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const chosen = Object.entries(env).some(([k, v]) => v !== undefined && (k.toUpperCase() === 'PYTHONIOENCODING' || k.toUpperCase() === 'PYTHONUTF8'))
  return chosen ? env : { ...env, PYTHONIOENCODING: 'utf-8' }
}

function describeExit(e: ExitInfo): string {
  if (e.error) return `could not run: ${e.error}`
  if (e.signal) return `signal ${e.signal}`
  return `code ${e.code}`
}

const TAIL_LINES = 20
const TAIL_LINE_CHARS = 500
const MAX_LINE_CHARS = 8192

class MiniappLog {
  private readonly file: RollingFile
  private readonly lines: LineSplitter
  private readonly recent = new LineTail(TAIL_LINES, TAIL_LINE_CHARS)

  constructor(
    path: string,
    maxBytes: number,
    private redact: Redact,
  ) {
    const hold = Math.max(0, (redact.reach ?? 0) - 1)
    this.lines = lineSplitter((line) => this.appLine(line), {
      maxLine: MAX_LINE_CHARS + hold,
      cut: (unfinished) => {
        const masked = this.redact(unfinished)
        return masked.length <= hold ? { line: masked, keep: '' } : { line: masked.slice(0, masked.length - hold), keep: masked.slice(masked.length - hold) }
      },
    })
    try {
      mkdirSync(dirname(path), { recursive: true })
    } catch {}
    this.file = new RollingFile(path, maxBytes)
  }

  note(text: string): void {
    this.write(`${new Date().toISOString()} [centralu] ${this.redact(text)}\n`)
  }

  stderr(chunk: Buffer): void {
    this.lines.push(chunk)
  }

  flush(): void {
    this.lines.flush()
  }

  tail(): string {
    return this.recent.text
  }

  mask(text: string): string {
    return this.redact(text)
  }

  tailLines(): string[] {
    return this.recent.snapshot()
  }

  close(): void {
    this.flush()
    this.file.close()
  }

  private appLine(line: string): void {
    const red = this.redact(line)
    this.recent.push(red)
    this.write(`${red}\n`)
  }

  private write(text: string): void {
    this.file.write(text)
  }
}
