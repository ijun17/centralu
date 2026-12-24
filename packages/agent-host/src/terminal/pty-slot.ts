import { errorMessage } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import { ensureToolPath } from '../env-path.js'
import { startFolder, usesShippedConpty } from '../os.js'
import { onShellExit } from './shell-exit.mjs'
import { KILL_GRACE_MS, killTree, stopTree } from '../os/kill-tree.js'

export type PtyExit = { exitCode: number; signal?: number; left?: boolean }

export type Pty = {
  pid?: number
  onData(cb: (data: string) => void): void
  onExit(cb: (e: PtyExit) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}
export function isPtyModule(m: unknown): m is PtyModule {
  return isObj(m) && typeof m.spawn === 'function'
}

export type PtyModule = {
  spawn(file: string, args: string[] | string, opts: Record<string, unknown>): Pty
}

export type ShellLaunch = { file: string; args: string[] | string }

export type PtyStreamSink = (e: { terminalId: string; data?: string; exitCode?: number | null }) => void

const PTY_OUTPUT_BYTES = 256 * 1024

export type PtyStart = {
  cols: number
  rows: number
  cwd: string
}

export class PtySlot {
  pty: Pty | null = null
  private leftOpen: Pty | null = null
  private ending: Pty | null = null
  output = ''

  constructor(
    readonly streamId: string,
    private readonly emit: PtyStreamSink,
    private readonly onExit: (exitCode: number | null) => void = () => {},
  ) {}

  get alive(): boolean {
    return this.pty !== null
  }

  append(data: string): void {
    this.output += data
    if (this.output.length > PTY_OUTPUT_BYTES) this.output = this.output.slice(this.output.length - PTY_OUTPUT_BYTES)
  }

  fail(text: string): void {
    this.append(text)
    this.emit({ terminalId: this.streamId, data: text })
    this.emit({ terminalId: this.streamId, exitCode: null })
  }

  start(load: () => PtyModule, launch: () => ShellLaunch, opts: PtyStart, failure: (stage: 'load' | 'spawn', message: string) => string): void {
    let mod: PtyModule
    try {
      mod = load()
    } catch (err) {
      return this.fail(failure('load', errorMessage(err)))
    }
    ensureToolPath()
    try {
      const handle = spawnPty(mod, launch(), {
        name: 'xterm-256color',
        cols: opts.cols,
        rows: opts.rows,
        cwd: startFolder(opts.cwd),
        env: { ...process.env, TERM: 'xterm-256color' },
      })
      this.wire(handle)
    } catch (err) {
      this.fail(failure('spawn', errorMessage(err)))
    }
  }

  wire(handle: Pty): void {
    this.pty = handle
    handle.onData((data) => {
      if (this.pty !== handle) return
      this.append(data)
      this.emit({ terminalId: this.streamId, data })
    })
    handle.onExit(() => releaseEnded(handle))
    onShellExit(handle, ({ exitCode, left }) => {
      if (left) this.keepOrClose(handle)
      if (this.pty !== handle) return
      this.pty = null
      this.onExit(exitCode ?? null)
      this.emit({ terminalId: this.streamId, exitCode: exitCode ?? null })
    })
  }

  write(data: string): void {
    this.pty?.write(data)
  }

  resize(cols: number, rows: number): void {
    try {
      this.pty?.resize(cols, rows)
    } catch {}
  }

  private keepOrClose(handle: Pty): void {
    if (this.pty === handle && this.ending !== handle) this.leftOpen = handle
    else handle.kill()
  }

  private endConsole(): void {
    this.ending = this.pty
    this.leftOpen?.kill()
    this.leftOpen = null
  }

  stop(): void {
    this.endConsole()
    const handle = this.pty
    if (handle) stopTree(handle, KILL_GRACE_MS, () => this.pty === handle)
  }

  discard(): void {
    this.endConsole()
    const handle = this.pty
    this.pty = null
    if (handle) stopTree(handle, KILL_GRACE_MS, () => true)
  }

  kill(): void {
    this.endConsole()
    if (this.pty) killTree(this.pty, 'SIGKILL')
  }
}

export function spawnPty(mod: PtyModule, launch: ShellLaunch, opts: Record<string, unknown>, shipped: boolean = usesShippedConpty()): Pty {
  if (!shipped) return mod.spawn(launch.file, launch.args, opts)
  try {
    return mod.spawn(launch.file, launch.args, { ...opts, useConptyDll: true })
  } catch (err) {
    if (!/conpty\.dll/i.test(errorMessage(err))) throw err
    console.error(`[pty] ${errorMessage(err)}; using the console of Windows instead`)
    return mod.spawn(launch.file, launch.args, opts)
  }
}

type WindowsPtyAgent = {
  _inSocket?: { destroy?: () => void }
  _outSocket?: { destroy?: () => void }
  _conoutSocketWorker?: { _worker?: { terminate?: () => Promise<number> } }
}

function windowsAgentOf(handle: Pty): WindowsPtyAgent | undefined {
  const agent: unknown = Reflect.get(handle, '_agent')
  return isObj(agent) ? agent : undefined
}

let warnedInternals = false

export function releaseEnded(handle: Pty): void {
  const agent = windowsAgentOf(handle)
  if (!agent) {
    if (handle.constructor?.name === 'WindowsTerminal') warnInternals('no _agent')
    return
  }
  const worker = agent._conoutSocketWorker?._worker
  const missing = [
    typeof agent._inSocket?.destroy !== 'function' && '_inSocket',
    typeof agent._outSocket?.destroy !== 'function' && '_outSocket',
    typeof worker?.terminate !== 'function' && '_conoutSocketWorker._worker',
  ].filter(Boolean)
  if (missing.length > 0) warnInternals(`no ${missing.join(', ')}`)
  try {
    agent._inSocket?.destroy?.()
    agent._outSocket?.destroy?.()
    void worker?.terminate?.().catch(() => {})
  } catch (err) {
    warnInternals(errorMessage(err))
  }
}

function warnInternals(what: string): void {
  if (warnedInternals) return
  warnedInternals = true
  console.error(`[pty] node-pty's Windows pty is not shaped as expected (${what}): an ended terminal may keep a thread and its pipes until the host exits`)
}
