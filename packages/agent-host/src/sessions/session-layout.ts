import type { SessionCore, SessionTable } from './session-core.js'
import type { GridPanel, SessionInfo } from '@cc/protocol'
import { appKeyOf, gridWithSuccessor } from '@cc/protocol'
import { later } from '../kernel/later.js'

export type SessionLayoutHost = Pick<SessionCore, 'emit' | 'meta' | 'orderSessions' | 'store'> & Pick<SessionTable, 'listSessions'>

export class SessionLayout {
  constructor(private readonly host: SessionLayoutHost) {}

  reorderSessions(projectId: string, orderedIds: readonly string[]): SessionInfo[] {
    const all = this.host.listSessions()
    const mine = new Set(all.filter((s) => s.projectId === projectId).map((s) => s.id))
    const rest = [...mine].filter((id) => !orderedIds.includes(id))
    const replacement = [...orderedIds.filter((id) => mine.has(id)), ...rest]
    let k = 0
    const globalOrder = all.map((s) => (mine.has(s.id) ? replacement[k++]! : s.id))
    this.host.store.sessions.setSessionOrder(globalOrder)
    this.host.orderSessions(globalOrder)
    return this.host.listSessions()
  }

  grid(): GridPanel[] {
    return this.host.store.grid.listGridView()
  }

  setGridView(panels: readonly GridPanel[]): GridPanel[] {
    const known = new Set(this.host.meta.keys())
    const projects = new Set(this.host.store.projects.listProjects().map((p) => p.id))
    const remote = (id: string) => !known.has(id) && (this.links.peek()?.knowsSession(id) ?? false)
    const appMachine = (p: Extract<GridPanel, { kind: 'app' }>): string | null =>
      p.projectId === null ? (p.machine && this.links.peek()?.linked(p.machine) ? p.machine : null) : (this.links.peek()?.projectMachine(p.projectId) ?? null)
    const seen = new Set<string>()
    const clean: GridPanel[] = []
    for (const p of panels) {
      if (p.kind === 'session') {
        const key = `session:${p.sessionId}`
        if (seen.has(key) || !(known.has(p.sessionId) || remote(p.sessionId))) continue
        seen.add(key)
        clean.push(p)
        continue
      }
      const { machine: _machine, ...own } = p
      const elsewhere = projects.has(p.projectId ?? '') ? null : appMachine(p)
      if (!elsewhere && (p.machine || (p.projectId !== null && !projects.has(p.projectId)))) continue
      const panel: GridPanel = elsewhere && p.projectId === null ? { ...own, machine: elsewhere } : own
      const key = `app:${appKeyOf(p.projectId, p.appId, elsewhere)}`
      if (seen.has(key)) continue
      seen.add(key)
      clean.push(panel)
    }
    this.host.store.grid.setGridView(clean, remote, (p) => (projects.has(p.projectId ?? '') ? null : appMachine(p)))
    this.host.emit({ type: 'grid_changed' })
    return clean
  }

  handedOff(from: string, to: string): void {
    const grid = gridWithSuccessor(this.grid(), from, to)
    if (grid) this.setGridView(grid)
  }

  readonly links = later<{ knowsSession(sessionId: string): boolean; linked(machine: string): boolean; projectMachine(projectId: string): string | null }>('the linked machines')
}
