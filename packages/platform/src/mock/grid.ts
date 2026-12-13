import { appKeyOf, GridPanel } from '@cc/protocol/client'
import type { AgentPort } from '../ports/index.js'
import { readStored, writeStored } from './stored.js'
import type { SessionStore } from './session-store.js'
import type { ProjectStore } from './project-store.js'

export class GridMock {
  private gridList: GridPanel[] | null = null
  get gridPanels(): GridPanel[] {
    if (this.gridList) return this.gridList
    const stored = readStored('cc-mock-grid')
    this.gridList = Array.isArray(stored) ? stored.flatMap((p: unknown) => { const r = GridPanel.safeParse(p); return r.success ? [r.data] : [] }) : []
    return this.gridList
  }
  set gridPanels(list: GridPanel[]) {
    this.gridList = list
    writeStored('cc-mock-grid', list)
  }
  readonly agents: Pick<AgentPort, 'grid' | 'setGridView'> = {
    grid: async () =>
      this.gridPanels.filter((p) =>
        p.kind === 'session' ? this.store.sessions.has(p.sessionId) : p.projectId === null || this.projectStore.list.some((x) => x.id === p.projectId),
      ),
    setGridView: async (panels: GridPanel[]) => {
      const seen = new Set<string>()
      this.gridPanels = panels.filter((p) => {
        const key = p.kind === 'session' ? `session:${p.sessionId}` : `app:${appKeyOf(p.projectId, p.appId)}`
        if (seen.has(key)) return false
        seen.add(key)
        return p.kind === 'session' ? this.store.sessions.has(p.sessionId) : p.projectId === null || this.projectStore.list.some((x) => x.id === p.projectId)
      })
      return [...this.gridPanels]
    },
  }

  constructor(
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
  ) {}
}
