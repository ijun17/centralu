import { rpcError } from '../../kernel/rpc-error.js'
import { waitForExit } from '../../timing.js'
import { lineSplitter } from '../../transport/json-lines.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { frameRecorder, type FrameRecorder } from '../frames/recorder.js'
import { spawnLocalAgent, type LocalSpawnSpec } from '../local-process.js'

export function tapProcess<P extends AgentProcess>(proc: P, recorder: FrameRecorder | undefined): P {
  if (!recorder) return proc
  const out = lineSplitter((line) => line.trim() && recorder.frame('out', line))
  const original: unknown = Reflect.get(proc.stdin, 'write')
  if (typeof original !== 'function') return proc
  Object.defineProperty(proc.stdin, 'write', {
    configurable: true,
    writable: true,
    value: (chunk: unknown, ...rest: unknown[]): unknown => {
      if (typeof chunk === 'string') out.push(chunk)
      else if (chunk instanceof Uint8Array) out.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      const written: unknown = Reflect.apply(original, proc.stdin, [chunk, ...rest])
      return written
    },
  })
  const incoming = lineSplitter((line) => line.trim() && recorder.frame('in', line))
  proc.stdout.on('data', (chunk: Buffer | string) => incoming.push(chunk))
  proc.once('exit', (code, signal) => recorder.exit(code, signal))
  return proc
}

function tapSessionProcess<P extends AgentProcess>(proc: P, sessionId: string): P {
  return tapProcess(proc, frameRecorder(sessionId))
}

export function toolNotInstalled(label: string, install?: string): Error {
  return rpcError(install ? `${label} is not installed. ${install}` : `${label} is not installed.`, 'tool_not_installed')
}

export function conversationGone(label: string): Error {
  return rpcError(`${label} has no record of this conversation`, 'conversation_gone')
}

export function isMissingProgram(err: unknown): boolean {
  const code: unknown = err instanceof Error ? Reflect.get(err, 'code') : undefined
  return code === 'ENOENT' || code === 'EACCES'
}

const STOP_GRACE_MS = 2_000

export type ToolStart = {
  sessionId?: string
  spawn?: (spec: LocalSpawnSpec) => AgentProcess
  stderrLine?: (line: string) => string | null
}

export function startToolProcess(spec: LocalSpawnSpec, how: ToolStart = {}): AgentProcess {
  const plain: AgentSpawnSpec = { command: spec.command, args: spec.args, env: spec.env, ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }), ...(spec.opensBrowser ? { opensBrowser: true } : {}) }
  const proc = (how.spawn ?? spawnLocalAgent)({ ...plain, ...(spec.signal ? { signal: spec.signal } : {}), endsWithHost: true })
  if (how.stderrLine) redactStderrTail(proc, how.stderrLine)
  return how.sessionId ? tapSessionProcess(proc, how.sessionId) : proc
}

function redactStderrTail(proc: AgentProcess, line: (line: string) => string | null): void {
  const tail = proc.stderrTail?.bind(proc)
  if (!tail) return
  Object.defineProperty(proc, 'stderrTail', {
    configurable: true,
    writable: true,
    value: (): string => redactLines(tail(), line),
  })
}

export function redactLines(text: string, line: (line: string) => string | null): string {
  return text
    .split('\n')
    .flatMap((l) => {
      const kept = line(l)
      return kept === null ? [] : [kept]
    })
    .join('\n')
}

export function logToolStderr(proc: AgentProcess, label: string, line?: (line: string) => string | null): void {
  if (line) {
    const lines = lineSplitter((l) => {
      const kept = line(l)?.trim()
      if (kept) console.error(`[${label}]`, kept.slice(0, 500))
    })
    proc.stderr?.on('data', (d: Buffer | string) => lines.push(d))
    return
  }
  proc.stderr?.on('data', (d) => {
    const s = String(d).trim()
    if (s) console.error(`[${label}]`, s.slice(0, 500))
  })
}

export async function stopToolProcess(proc: AgentProcess, opts: { graceMs?: number; exited?: boolean } = {}): Promise<void> {
  proc.stdin.end()
  const gone = opts.exited === true || (await waitForExit(proc, opts.graceMs ?? STOP_GRACE_MS))
  if (!gone) proc.kill('SIGKILL')
}

export type ToolLaunch = (resume: { externalId: string } | null) => Promise<AgentSpawnSpec | null>

export class SessionProcess {
  private proc: AgentProcess | null = null
  private id: string | null
  private closed = false
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly label: string,
    private readonly launch: ToolLaunch,
    private readonly how: ToolStart & {
      graceMs?: number
      install?: string
      onStart?: (proc: AgentProcess) => void
    },
    resumeExternalId: string | null,
  ) {
    this.id = resumeExternalId
  }

  get current(): AgentProcess | null {
    return this.proc && !ended(this.proc) ? this.proc : null
  }

  get externalId(): string | null {
    return this.id
  }

  noteExternalId(id: string, from?: AgentProcess): void {
    if (from && from !== this.proc) return
    this.id = id
  }

  start(): Promise<AgentProcess> {
    return this.serial(() => this.startNow())
  }

  relaunch(): Promise<AgentProcess> {
    return this.serial(async () => {
      await this.stopNow()
      return this.startNow()
    })
  }

  interrupt(signal: NodeJS.Signals = 'SIGINT'): boolean {
    return this.current?.kill(signal) ?? false
  }

  stop(): Promise<void> {
    return this.serial(() => this.stopNow())
  }

  close(): Promise<void> {
    this.closed = true
    return this.serial(() => this.stopNow())
  }

  private serial<T>(step: () => Promise<T>): Promise<T> {
    const next = this.chain.then(step, step)
    this.chain = next.catch(() => {})
    return next
  }

  private async startNow(): Promise<AgentProcess> {
    if (this.closed) throw new Error(`${this.label}'s session is closed`)
    if (this.current) throw new Error(`${this.label} is already running`)
    const spec = await this.launch(this.id === null ? null : { externalId: this.id })
    if (!spec) throw toolNotInstalled(this.label, this.how.install)
    if (this.closed) throw new Error(`${this.label}'s session is closed`)
    const proc = startToolProcess(spec, this.how)
    this.proc = proc
    this.how.onStart?.(proc)
    return proc
  }

  private async stopNow(): Promise<void> {
    const proc = this.proc
    this.proc = null
    if (proc) await stopToolProcess(proc, { exited: ended(proc), ...(this.how.graceMs === undefined ? {} : { graceMs: this.how.graceMs }) })
  }
}

const ended = (proc: AgentProcess): boolean => proc.exitCode !== null || proc.signalCode != null
