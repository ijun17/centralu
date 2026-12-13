import type { ProjectFiles } from './workspace/port.js'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { errorMessage } from '@cc/protocol'
import { settlePlace } from './places.js'

export type ProjectDeletionHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & {
  trashWithProject: (sessionId: string) => Promise<void>
  forgetProjectApps: (projectId: string) => void
  readonly worktreeRoot: string
}

export class ProjectDeletion {
  constructor(
    private readonly host: ProjectDeletionHost,
    private readonly projects: { readonly registry: Pick<ProjectRegistry, 'projectRow'>; readonly files: Pick<ProjectFiles, 'forgetProject'> },
  ) {}

  async deleteProject(projectId: string): Promise<void> {
    const mine = [...this.host.meta.values()].filter((s) => s.projectId === projectId)
    const leavesFirst = [...mine].sort(
      (a, b) => Number(!!b.parentSessionId) - Number(!!a.parentSessionId),
    )
    for (const s of leavesFirst) await this.host.trashWithProject(s.id).catch(() => {})
    const row = this.projects.registry.projectRow(projectId)
    const root = row?.path
    this.host.store.trash.deleteProject(projectId)
    if (row) this.host.emit({ type: 'projects_changed' })
    this.host.forgetProjectApps(projectId)
    this.projects.files.forgetProject(projectId, root)
  }

  private readonly settling = new Map<string, Promise<void>>()

  settlePlace(projectId: string): Promise<void> {
    const under = this.settling.get(projectId)
    if (under) return under
    const run = settlePlace(this.host, (id) => this.deleteProject(id), projectId).finally(() => this.settling.delete(projectId))
    this.settling.set(projectId, run)
    return run
  }

  async settlePlaces(): Promise<void> {
    for (const id of this.host.store.projects.madePlaces()) {
      await this.settlePlace(id).catch((e: unknown) => console.error(`[projects] the place ${id} was not settled: ${errorMessage(e)}`))
    }
  }
}
