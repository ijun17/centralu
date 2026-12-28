import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { whichTool } from '../env-path.js'
import { commandInterpreter, powershell } from '../os.js'
import { PtySlot, isPtyModule, type PtyModule, type PtyStreamSink, type ShellLaunch } from './pty-slot.js'
import type { EndedTerminal } from '../updates/port.js'

const require = createRequire(import.meta.url)

export function loadNodePty(): PtyModule {
  const loaded: unknown = require('node-pty')
  if (!isPtyModule(loaded)) throw new Error('node-pty did not load as a terminal module')
  return loaded
}

export type { PtyModule } from './pty-slot.js'

export type TerminalHandle = {
  id: string
  cwd: string
  title: string
  history(): string
  alive: boolean
}

type Entry = {
  id: string
  cwd: string
  title: string
  slot: PtySlot
  cols: number
  rows: number
}

export type TerminalSink = PtyStreamSink

export class TerminalService {
  private byCwd = new Map<string, Entry[]>()
  private byId = new Map<string, Entry>()
  private counter = 0

  constructor(
    private emit: TerminalSink,
    private ptys?: PtyModule,
  ) {}

  list(cwd: string): TerminalHandle[] {
    return (this.byCwd.get(cwd) ?? []).map((e) => this.toHandle(e))
  }

  create(cwd: string, cols: number, rows: number): TerminalHandle {
    const siblings = this.byCwd.get(cwd) ?? []
    const entry = this.entry(`term-${++this.counter}`, cwd, `Terminal ${siblings.length + 1}`, cols, rows)
    siblings.push(entry)
    this.byCwd.set(cwd, siblings)
    this.byId.set(entry.id, entry)
    this.start(entry, cols, rows)
    return this.toHandle(entry)
  }

  close(terminalId: string): void {
    const e = this.byId.get(terminalId)
    if (!e) return
    const handle = e.slot.pty
    e.slot.stop()
    if (handle && process.platform !== 'win32') {
      try {
        handle.kill()
      } catch {}
    }
    this.byId.delete(terminalId)
    const siblings = (this.byCwd.get(e.cwd) ?? []).filter((x) => x.id !== terminalId)
    if (siblings.length === 0) this.byCwd.delete(e.cwd)
    else {
      siblings.forEach((x, i) => (x.title = `Terminal ${i + 1}`))
      this.byCwd.set(e.cwd, siblings)
    }
  }

  input(terminalId: string, data: string): void {
    this.byId.get(terminalId)?.slot.write(data)
  }

  resize(terminalId: string, cols: number, rows: number): void {
    const e = this.byId.get(terminalId)
    if (e) this.doResize(e, cols, rows)
  }

  restart(terminalId: string, cols: number, rows: number): TerminalHandle | null {
    const e = this.byId.get(terminalId)
    if (!e) return null
    e.slot.discard()
    e.slot.append('\r\n\x1b[2m— shell restarted —\x1b[0m\r\n')
    this.start(e, cols, rows)
    return this.toHandle(e)
  }

  closeCwd(cwd: string): void {
    for (const e of this.byCwd.get(cwd) ?? []) {
      e.slot.stop()
      this.byId.delete(e.id)
    }
    this.byCwd.delete(cwd)
  }

  moveCwd(from: string, to: string): void {
    const moved = this.byCwd.get(from)
    if (!moved) return
    for (const e of moved) e.cwd = to
    this.byCwd.delete(from)
    this.byCwd.set(to, moved)
  }

  snapshot(): EndedTerminal[] {
    return [...this.byId.values()].map((e) => ({ cwd: e.cwd, cols: e.cols, rows: e.rows }))
  }

  liveCount(): number {
    let n = 0
    for (const e of this.byId.values()) if (e.slot.alive) n++
    return n
  }

  disposeAll(): void {
    for (const e of this.byId.values()) e.slot.kill()
    this.byCwd.clear()
    this.byId.clear()
  }

  protected loadPty(): PtyModule {
    return this.ptys ?? loadNodePty()
  }

  private entry(id: string, cwd: string, title: string, cols: number, rows: number): Entry {
    return { id, cwd, title, slot: new PtySlot(id, this.emit), cols, rows }
  }

  private toHandle(e: Entry): TerminalHandle {
    return { id: e.id, cwd: e.cwd, title: e.title, history: () => e.slot.output, alive: e.slot.alive }
  }

  private doResize(e: Entry, cols: number, rows: number): void {
    if (cols < 2 || rows < 2) return
    e.cols = cols
    e.rows = rows
    e.slot.resize(cols, rows)
  }

  private start(e: Entry, cols: number, rows: number): void {
    e.cols = cols
    e.rows = rows
    e.slot.start(
      () => this.loadPty(),
      () => interactiveShell(),
      { cols, rows, cwd: e.cwd },
      (stage, message) => `\r\n\x1b[2m${stage === 'load' ? 'Could not open terminal' : 'Could not start shell'}: ${message}\x1b[0m\r\n`,
    )
  }
}

export type { ShellLaunch } from './pty-slot.js'

type ShellEnv = Record<string, string | undefined>

export function interactiveShell(
  platform: NodeJS.Platform = process.platform,
  env: ShellEnv = process.env,
  find: (name: string) => string | null = (name) => whichTool(name),
): ShellLaunch {
  if (platform !== 'win32') return { file: shellPath(), args: ['-l'] }
  const pwsh = find('pwsh')
  if (pwsh) return { file: pwsh, args: ['-NoLogo'] }
  return { file: powershell(env), args: ['-NoLogo'] }
}

export function commandShell(command: string, platform: NodeJS.Platform = process.platform, env: ShellEnv = process.env): ShellLaunch {
  if (platform !== 'win32') return { file: shellPath(), args: ['-lc', command] }
  return { file: commandInterpreter(env), args: `/d /s /c "${command}"` }
}

export function shellPath(): string {
  const fromEnv = process.env.SHELL
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (existsSync(candidate)) return candidate
  }
  return process.platform === 'win32' ? 'powershell.exe' : '/bin/sh'
}

