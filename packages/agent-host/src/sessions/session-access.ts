import type { SessionInfo } from '@cc/protocol'
import type { Worktree } from '../dev-services/git-worktree.js'
import { canonicalPath, folderMissing } from '../dev-services/path-guard.js'
import { realOs } from '../os/real.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { SessionsModules } from './other-modules.js'
import type { SessionWorktree } from './worktree/port.js'

export type SessionAccessHost = Pick<SessionCore, 'meta' | 'starting' | 'store'> & Pick<SessionTable, 'sessionOf'>

export type SessionAccessOwn = {
  readonly worktree: Pick<SessionWorktree, 'folders' | 'worktrees'>
}

export type FolderUser = { id: string; name: string; real: string; project: boolean; projectId: string | null }

const worktreeGoing = () => rpcError('The session worktree is being removed')

export class SessionAccess {
  constructor(
    private readonly host: SessionAccessHost,
    private readonly own: () => SessionAccessOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  cwdFor(m: SessionInfo): string {
    return m.folder ?? this.modules().projects.registry.cwdOf(m.projectId)
  }

  async heirFolder({ folder, worktree, projectId }: SessionInfo): Promise<{ cwd: string; inWorktree?: Worktree }> {
    if (!folder || this.own().worktree.folders.madeFor(folder)?.projectId !== projectId || (await folderMissing(folder))) return { cwd: this.modules().projects.registry.cwdOf(projectId) }
    return { cwd: folder, ...(worktree ? { inWorktree: worktree } : {}) }
  }

  folderUsers(): FolderUser[] {
    const { meta, starting, store } = this.host
    const there = [...meta.values()].map((s) => ({ id: s.id, name: s.name, cwd: s.folder, project: false, projectId: s.projectId }))
    const coming = [...starting].filter(([id, s]) => !s.ended && !meta.has(id)).map(([id, s]) => ({ id, name: s.row?.name ?? 'New session', cwd: s.cwd, project: false, projectId: s.projectId ?? null }))
    const projects = store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, cwd: p.path, project: true, projectId: null }))
    return [...there, ...coming, ...projects].flatMap(({ cwd, ...user }) => (cwd ? [{ ...user, real: canonicalPath(cwd) }] : []))
  }

  usersInside(folder: string, except?: string, users: readonly FolderUser[] = this.folderUsers()): FolderUser[] {
    const { paths } = realOs()
    const root = canonicalPath(folder)
    const own = paths.path.basename(folder)
    return users.filter((u) => u.id !== except && !(u.project && u.id === own) && paths.inside(root, u.real))
  }

  notBeingRemoved(sessionId: string): void {
    if (this.own().worktree.worktrees.worktreeCleanupBlocks(sessionId)) throw worktreeGoing()
  }

  folderNotBeingRemoved(cwd: string): void {
    if (this.own().worktree.worktrees.beingRemoved(cwd)) throw worktreeGoing()
  }

  openSession(sessionId: string): SessionInfo {
    this.notBeingRemoved(sessionId)
    return this.host.sessionOf(sessionId)
  }
}
