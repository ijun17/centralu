import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { TerminalsMock } from './terminals.js'

export class CommandsMock {
  commandRuns = new Map<
    string,
    {
      command: string
      runId: string
      running: boolean
      exitCode: number | null
      startedAt: number
      history: string
    }
  >()
  stopDoesNotEnd = false
  private runKey(projectId: string, command: string): string {
    return `${projectId}\u0000${command}`
  }
  emitCommandOutput(projectId: string, command: string, data: string): void {
    const r = this.commandRuns.get(this.runKey(projectId, command))
    if (!r) return
    r.history += data
    for (const h of this.terminalsMock.termHandlers) h({ terminalId: r.runId, data })
  }
  exitCommand(projectId: string, command: string, exitCode: number): void {
    const r = this.commandRuns.get(this.runKey(projectId, command))
    if (!r || !r.running) return
    r.running = false
    r.exitCode = exitCode
    for (const h of this.terminalsMock.termExitHandlers) h({ terminalId: r.runId, exitCode })
  }

  async stopDropped(projectId: string, keep: ReadonlySet<string>): Promise<void> {
    for (const [key, r] of this.commandRuns) {
      if (!key.startsWith(`${projectId}\u0000`) || !r.running || keep.has(r.command)) continue
      if (this.stopDoesNotEnd) throw new Error(`${r.command} did not stop, so it stays on the list`)
      this.exitCommand(projectId, r.command, 130)
    }
  }

  readonly commands: HostCalls['commands'] = {
    run: async ({ projectId, command }) => {
      const r = {
        command,
        runId: `mock-run-${this.clock.next()}`,
        running: true,
        exitCode: null as number | null,
        startedAt: this.clock.now(),
        history: '',
      }
      this.commandRuns.set(this.runKey(projectId, command), r)
      const { history: _h, ...rest } = r
      return rest
    },
    stop: async ({ projectId, command }) => {
      this.exitCommand(projectId, command, 130)
    },
    state: async ({ projectId }) => {
      const out = []
      for (const [k, r] of this.commandRuns) {
        if (!k.startsWith(`${projectId}\u0000`)) continue
        const { history: _h, ...rest } = r
        out.push(rest)
      }
      return { runs: out }
    },
    log: async ({ projectId, command }) => {
      const r = this.commandRuns.get(this.runKey(projectId, command))
      return { run: r ? { ...r } : null }
    },
    resize: async () => {},
  }

  constructor(
    private readonly clock: MockClock,
    private readonly terminalsMock: TerminalsMock,
  ) {}
}
