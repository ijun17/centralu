import type { ProjectFiles } from './workspace/port.js'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { errorMessage } from '@cc/protocol'
import { settlePlace, type Release, type Settled, type SettleHost } from './places.js'

export type ProjectDeletionHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & {
  readonly record: SettleHost['record']
  trashWithProject: (sessionId: string) => Promise<void>
  forgetProjectApps: (projectId: string) => void
  releaseProjectApps: Release
  readonly worktreeRoot: string
}

export class ProjectDeletion {
  constructor(
    private readonly host: ProjectDeletionHost,
    private readonly projects: { readonly registry: Pick<ProjectRegistry, 'projectRow'>; readonly files: Pick<ProjectFiles, 'forgetProject' | 'releaseWatchers'> },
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

  private readonly settling = new Map<string, Promise<Settled>>()

  private readonly kept = new Set<string>()

  settlePlace(projectId: string): Promise<Settled> {
    const under = this.settling.get(projectId)
    if (under) return under
    const run = settlePlace(this.host, { deleteProject: (id) => this.deleteProject(id), release: (id, during) => this.host.releaseProjectApps(id, () => this.projects.files.releaseWatchers(id, during)), stopping: this.stopping.signal }, projectId)
      .then((settled) => {
        if (settled === 'kept') this.kept.add(projectId)
        else this.kept.delete(projectId)
        return settled
      })
      .finally(() => this.settling.delete(projectId))
    this.settling.set(projectId, run)
    return run
  }

  async settleAfterArchive(projectId: string): Promise<void> {
    await this.settleEach([projectId, ...[...this.kept].filter((id) => id !== projectId)])
  }

  async settlePlaces(): Promise<void> {
    await this.settleEach(this.host.store.projects.listProjects().map((p) => p.id))
  }

  private readonly rounds = new Set<Promise<void>>()

  private readonly stopping = new AbortController()

  async stop(): Promise<void> {
    this.stopping.abort()
    await Promise.allSettled([...this.rounds])
  }

  private settleEach(ids: readonly string[]): Promise<void> {
    const round = (async () => {
      for (const id of ids) {
        await this.settlePlace(id).catch((e: unknown) => console.error(`[projects] the place ${id} was not settled: ${errorMessage(e)}`))
      }
    })().finally(() => this.rounds.delete(round))
    this.rounds.add(round)
    return round
  }
}
