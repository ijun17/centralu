import type { ProjectFiles } from './workspace/port.js'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { errorMessage } from '@cc/protocol'
import { removeData } from '../dev-services/data-folder.js'
import { asideFolder, goneFolder, sweepUnfinishedPlaces, whileHeld } from './places.js'
import { realOs } from '../os/real.js'
import { TrashRefused, trashFolder } from '../os/trash.js'
import { isHeld } from '../os/held.js'
import { trashKind } from '../os.js'

export type FolderTrashed = { folder: 'trashed' } | { folder: 'stayed'; reason: string }

export type ProjectDeletionHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & {
  trashWithProject: (sessionId: string) => Promise<void>
  forgetProjectApps: (projectId: string) => void
  endSchedules: (projectId: string) => void
  readonly worktreeRoot: string
}

export class ProjectDeletion {
  constructor(
    private readonly host: ProjectDeletionHost,
    private readonly projects: { readonly registry: Pick<ProjectRegistry, 'projectRow'>; readonly files: Pick<ProjectFiles, 'forgetProject' | 'releaseWatchers'> },
    private readonly trash: (path: string) => Promise<void> = (path) => trashFolder(realOs(), trashKind(), path),
  ) {}

  async trashFolder(path: string): Promise<FolderTrashed> {
    const tried = await whileHeld(() => this.trash(path), this.stopping.signal)
    const result: FolderTrashed = !tried ? { folder: 'stayed', reason: STOPPING } : tried.moved ? { folder: 'trashed' } : { folder: 'stayed', reason: whyItStayed(tried.error) }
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
    this.host.endSchedules(projectId)
    this.projects.files.forgetProject(projectId, root)
  }

  async moveAside(id: string, path: string, lost: (aside: string) => Promise<string | null>): Promise<void> {
    const [aside, gone] = [asideFolder(this.host, id), goneFolder(this.host, id)]
    const { files, paths } = realOs()
    await files.promises.mkdir(paths.path.dirname(gone), { recursive: true })
    const tried = await whileHeld(() => files.promises.rename(path, aside), this.stopping.signal)
    if (!tried?.moved) throw new Error(tried ? whyItStayed(tried.error) : STOPPING)
    try {
      const why = await lost(aside)
      if (why) throw new Error(why)
      await files.promises.rename(aside, gone)
    } catch (e) {
      const back = await this.putBack(id, path).then(() => '', (cause: unknown) => `; ${errorMessage(cause)}`)
      throw new Error(whyItStayed(e) + back)
    }
    void removeData(gone).catch((e: unknown) => console.error(`[projects] the rest of ${gone} goes at the next start: ${errorMessage(e)}`))
  }

  async putBack(id: string, path: string): Promise<boolean> {
    const aside = asideFolder(this.host, id)
    const { files } = realOs()
    if (!files.existsSync(aside)) return false
    await files.promises.rename(aside, path).catch(() => {
      throw new Error(`its files are at ${aside}, as they could not be moved back`)
    })
    return true
  }

  removePlace(id: string, aside: () => Promise<void>): Promise<void> {
    return this.projects.files.releaseWatchers(id, async () => {
      await aside()
      await this.deleteProject(id)
    })
  }

  private swept: Promise<void> = Promise.resolve()

  private readonly stopping = new AbortController()

  sweepUnfinishedPlaces(): void {
    this.swept = sweepUnfinishedPlaces(this.host, (id) => this.deleteProject(id), this.stopping.signal).catch((e: unknown) => console.error(`[projects] what an earlier host left of its places was not removed: ${errorMessage(e)}`))
  }

  async stop(): Promise<void> {
    this.stopping.abort()
    await this.swept
  }
}

const STOPPING = 'Centralu was stopping'

const whyItStayed = (error: unknown): string => (error instanceof TrashRefused ? error.message : isHeld(error) ? 'a program or an open file there still holds it' : errorMessage(error))
