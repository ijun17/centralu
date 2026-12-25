import type { ProjectFiles } from './workspace/port.js'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { errorMessage } from '@cc/protocol'
import { realFoldersInUse, settlePlace, sweepUnfinishedPlaces, whileHeld, type Settled, type SettleHost } from './places.js'
import { realOs } from '../os/real.js'
import { TrashRefused, trashFolder } from '../os/trash.js'
import { isHeld } from '../os/held.js'
import { trashKind } from '../os.js'

export type FolderTrashed = { folder: 'trashed' } | { folder: 'stayed'; reason: string }

export type ProjectDeletionHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & {
  readonly starting: SettleHost['starting']
  trashWithProject: (sessionId: string) => Promise<void>
  forgetProjectApps: (projectId: string) => void
  readonly worktreeRoot: string
}

export class ProjectDeletion {
  constructor(
    private readonly host: ProjectDeletionHost,
    private readonly projects: { readonly registry: Pick<ProjectRegistry, 'projectRow'>; readonly files: Pick<ProjectFiles, 'forgetProject' | 'releaseWatchers'> },
    private readonly trash: (path: string) => Promise<void> = (path) => trashFolder(realOs(), trashKind(), path),
  ) {}

  async trashFolder(path: string): Promise<FolderTrashed> {
    const tried = await whileHeld(() => this.trash(path), () => true, this.stopping.signal)
    const result: FolderTrashed = !tried ? { folder: 'stayed', reason: 'Centralu was stopping' } : tried.moved ? { folder: 'trashed' } : { folder: 'stayed', reason: whyItStayed(tried.error) }
    console.error(result.folder === 'trashed' ? `[projects] moved ${path} to the operating system's bin, as its project's delete asked` : `[projects] ${path} stays: its project's delete asked to move it to the operating system's bin, but ${result.reason}`)
    return result
  }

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

  private swept: Promise<void> = Promise.resolve()

  sweepUnfinishedPlaces(): void {
    this.swept = this.inRound(() => sweepUnfinishedPlaces(this.host, this.stopping.signal)).catch((e: unknown) => console.error(`[projects] what an earlier host left of its places was not removed: ${errorMessage(e)}`))
  }

  settlePlace(projectId: string, inUse?: readonly string[]): Promise<Settled> {
    const under = this.settling.get(projectId)
    if (under) return under
    const run = this.swept
      .then(() => this.stopping.signal.aborted ? 'left' : settlePlace(this.host, { deleteProject: (id) => this.deleteProject(id), release: (id, during) => this.projects.files.releaseWatchers(id, during), stopping: this.stopping.signal }, projectId, inUse))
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

  settlePlaces(projectIds: readonly string[]): Promise<void> {
    return this.inRound(async () => {
      await this.swept
      if (this.stopping.signal.aborted) return
      await this.settleEach(projectIds, await realFoldersInUse(this.host))
    })
  }

  private readonly rounds = new Set<Promise<void>>()

  private readonly stopping = new AbortController()

  async stop(): Promise<void> {
    this.stopping.abort()
    await Promise.allSettled([...this.rounds])
  }

  private settleEach(ids: readonly string[], inUse?: readonly string[]): Promise<void> {
    return this.inRound(async () => {
      for (const id of ids) {
        await this.settlePlace(id, inUse).catch((e: unknown) => console.error(`[projects] the place ${id} was not settled: ${errorMessage(e)}`))
      }
    })
  }

  private inRound(work: () => Promise<void>): Promise<void> {
    const round = work().finally(() => this.rounds.delete(round))
    this.rounds.add(round)
    return round
  }
}

const whyItStayed = (error: unknown): string => (error instanceof TrashRefused ? error.message : isHeld(error) ? 'a program or an open file there still holds it' : errorMessage(error))
