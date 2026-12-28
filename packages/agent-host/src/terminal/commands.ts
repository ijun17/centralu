import { commandShell, loadNodePty, type PtyModule } from './terminal.js'
import type { EndedRun } from '../updates/port.js'
import { PtySlot, type PtyStreamSink } from './pty-slot.js'
import { KILL_GRACE_MS } from '../os/kill-tree.js'


export type CommandRun = {
  command: string
  runId: string
  running: boolean
  exitCode: number | null
  startedAt: number
  history: string
}

type Entry = {
  cwd: string
  command: string
  runId: string
  slot: PtySlot
  exitCode: number | null
  startedAt: number
  ended: Promise<void>
}

const STOP_WAIT_MS = KILL_GRACE_MS + 5_000

export type CommandSink = PtyStreamSink

export class CommandRunner {
  private entries = new Map<string, Entry>()
  private counter = 0

  constructor(
    private emit: CommandSink,
    private ptys?: PtyModule,
  ) {}

  private key(cwd: string, command: string): string {
    return `${cwd}\u0000${command}`
  }

  private stopEntry(e: Entry): void {
    e.slot.stop()
  }

  run(cwd: string, command: string, cols = 100, rows = 30, before = ''): CommandRun {
    const existing = this.entries.get(this.key(cwd, command))
    if (existing) this.stopEntry(existing)

    const entry = this.entry(cwd, command, `run-${++this.counter}`, Date.now())
    this.entries.set(this.key(cwd, command), entry)
    if (before) entry.slot.append(before)
    this.start(entry, cols, rows)
    return this.toRun(entry)
  }

  stop(cwd: string, command: string): void {
    const e = this.entries.get(this.key(cwd, command))
    if (e) this.stopEntry(e)
  }

  async stopDropped(cwd: string, keep: ReadonlySet<string>): Promise<void> {
    const dropped = [...this.entries.values()].filter((e) => e.cwd === cwd && !keep.has(e.command))
    const going = dropped.filter((e) => e.slot.alive)
    for (const e of dropped) this.stopEntry(e)
    const late = await Promise.all(
      going.map((e) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const deadline = new Promise<string>((resolve) => (timer = setTimeout(() => resolve(e.command), STOP_WAIT_MS)))
        return Promise.race([e.ended.then(() => null), deadline]).finally(() => clearTimeout(timer))
      }),
    )
    const still = late.find((c) => c !== null)
    if (still) throw new Error(`${still} did not stop, so it stays on the list`)
  }

  stopCwd(cwd: string): void {
    for (const [key, e] of this.entries) {
      if (e.cwd !== cwd) continue
      this.stopEntry(e)
      this.entries.delete(key)
    }
  }

  moveCwd(from: string, to: string): void {
    for (const [key, e] of [...this.entries]) {
      if (e.cwd !== from) continue
      e.cwd = to
      this.entries.delete(key)
      this.entries.set(this.key(to, e.command), e)
    }
  }

  state(cwd: string): Omit<CommandRun, 'history'>[] {
    const out: Omit<CommandRun, 'history'>[] = []
    for (const e of this.entries.values()) {
      if (e.cwd !== cwd) continue
      const { history: _history, ...rest } = this.toRun(e)
      out.push(rest)
    }
    return out
  }

  log(cwd: string, command: string): CommandRun | null {
    const e = this.entries.get(this.key(cwd, command))
    return e ? this.toRun(e) : null
  }

  resize(cwd: string, command: string, cols: number, rows: number): void {
    if (cols < 2 || rows < 2) return
    this.entries.get(this.key(cwd, command))?.slot.resize(cols, rows)
  }

  liveCount(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.slot.alive) n++
    return n
  }

  runningSnapshot(): EndedRun[] {
    return [...this.entries.values()].filter((e) => e.slot.alive).map((e) => ({ cwd: e.cwd, command: e.command }))
  }

  disposeAll(): void {
    for (const e of this.entries.values()) e.slot.kill()
    this.entries.clear()
  }

  protected loadPty(): PtyModule {
    return this.ptys ?? loadNodePty()
  }

  private entry(cwd: string, command: string, runId: string, startedAt: number): Entry {
    let end = () => {}
    const entry: Entry = {
      cwd,
      command,
      runId,
      slot: new PtySlot(runId, this.emit, (exitCode) => {
        entry.exitCode = exitCode
        end()
      }),
      exitCode: null,
      startedAt,
      ended: new Promise((resolve) => (end = resolve)),
    }
    return entry
  }

  private toRun(e: Entry): CommandRun {
    return {
      command: e.command,
      runId: e.runId,
      running: e.slot.alive,
      exitCode: e.exitCode,
      startedAt: e.startedAt,
      history: e.slot.output,
    }
  }

  private start(e: Entry, cols: number, rows: number): void {
    e.slot.start(
      () => this.loadPty(),
      () => commandShell(e.command),
      { cols, rows, cwd: e.cwd },
      (_stage, message) => `Could not run: ${message}\r\n`,
    )
  }
}
