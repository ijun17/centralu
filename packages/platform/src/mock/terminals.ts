import { deliver } from '../deliver.js'
import type { HostCalls, EventsPort } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { ProjectStore } from './project-store.js'
import { mockError } from './mock-error.js'

export class TerminalsMock {
  terminalState: {
    byCwd: Map<string, { id: string; title: string; history: string; alive: boolean }[]>
    input: { terminalId: string; data: string }[]
    resized: { terminalId: string; cols: number; rows: number }[]
    closed: string[]
  } = { byCwd: new Map(), input: [], resized: [], closed: [] }
  createError: string | null = null
  termHandlers = new Set<(e: { terminalId: string; data: string }) => void>()
  termExitHandlers = new Set<(e: { terminalId: string; exitCode: number | null }) => void>()

  emitTerminal(terminalId: string, data: string): void {
    for (const [, list] of this.terminalState.byCwd) {
      for (const t of list) if (t.id === terminalId) t.history += data
    }
    deliver(this.termHandlers, { terminalId, data })
  }

  emitTerminalExit(terminalId: string, exitCode: number | null): void {
    for (const [, list] of this.terminalState.byCwd) {
      for (const t of list) if (t.id === terminalId) t.alive = false
    }
    deliver(this.termExitHandlers, { terminalId, exitCode })
  }

  private cwdOf(projectId: string): string {
    return this.projectStore.list.find((p) => p.id === projectId)?.path ?? projectId
  }

  readonly terminal: HostCalls['terminal'] = {
    list: async ({ projectId }) => {
      const cwd = this.cwdOf(projectId)
      const terminals = (this.terminalState.byCwd.get(cwd) ?? []).map((t) => ({
        terminalId: t.id,
        cwd,
        title: t.title,
        history: t.history,
        alive: t.alive,
      }))
      return { terminals }
    },
    create: async ({ projectId }) => {
      if (this.createError !== null) throw new Error(this.createError)
      const cwd = this.cwdOf(projectId)
      const list = this.terminalState.byCwd.get(cwd) ?? []
      const t = {
        id: `mock-term-${this.clock.next()}`,
        title: `Terminal ${list.length + 1}`,
        history: '',
        alive: true,
      }
      list.push(t)
      this.terminalState.byCwd.set(cwd, list)
      return { terminalId: t.id, cwd, title: t.title, history: t.history, alive: true }
    },
    close: async ({ terminalId }) => {
      this.terminalState.closed.push(terminalId)
      for (const [cwd, list] of this.terminalState.byCwd) {
        const next = list.filter((t) => t.id !== terminalId)
        if (next.length === list.length) continue
        next.forEach((t, i) => (t.title = `Terminal ${i + 1}`))
        if (next.length === 0) this.terminalState.byCwd.delete(cwd)
        else this.terminalState.byCwd.set(cwd, next)
      }
    },
    input: async ({ terminalId, data }) => {
      this.terminalState.input.push({ terminalId, data })
    },
    resize: async ({ terminalId, cols, rows }) => {
      this.terminalState.resized.push({ terminalId, cols, rows })
    },
    restart: async ({ terminalId }) => {
      for (const [cwd, list] of this.terminalState.byCwd) {
        for (const t of list) {
          if (t.id !== terminalId) continue
          t.alive = true
          return { terminalId: t.id, cwd, title: t.title, history: t.history, alive: true }
        }
      }
      throw mockError('Terminal not found')
    },
  }

  readonly events: Pick<EventsPort, 'onTerminalOutput' | 'onTerminalExit'> = {
    onTerminalOutput: (h: (e: { terminalId: string; data: string }) => void) => {
      this.termHandlers.add(h)
      return () => this.termHandlers.delete(h)
    },
    onTerminalExit: (h: (e: { terminalId: string; exitCode: number | null }) => void) => {
      this.termExitHandlers.add(h)
      return () => this.termExitHandlers.delete(h)
    },
  }

  constructor(
    private readonly clock: MockClock,
    private readonly projectStore: ProjectStore,
  ) {}
}
