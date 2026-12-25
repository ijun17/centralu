import { errorMessage, isProjectId } from '@cc/protocol'
import { gitWorktreeList, gitWorktreeRemove } from '../../dev-services/git-worktree.js'
import { canonicalPath, canonicalPathLater } from '../../dev-services/path-guard.js'
import { isUuid } from '../../kernel/uuid.js'
import { realOs } from '../../os/real.js'
import type { SessionsModules } from '../other-modules.js'
import type { SessionCore } from '../session-core.js'

type LeftoverDeps = {
  readonly host: Pick<SessionCore, 'meta' | 'starting' | 'store'> & { readonly worktreeRoot: string }
  projects(): SessionsModules['projects']
  unstarted(): string[]
  readonly removing: Map<string, string>
}

type FolderUsers = { ids: Set<string>; paths: string[]; folderOf: (path: string) => string | null }

type Claim = { dir: string; repo: string; folders: string[] }

async function childFolders(dir: string): Promise<string[]> {
  const entries = await realOs().files.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.filter((e) => e.isDirectory()).map((e) => e.name)
}

export class LeftoverWorktrees {
  constructor(private readonly d: LeftoverDeps) {}

  async sweep(): Promise<void> {
    const { path: p } = realOs().paths
    const root = this.d.host.worktreeRoot
    const found = new Map<string, string[]>()
    for (const projectId of (await childFolders(root)).filter(isProjectId)) {
      const dir = p.join(root, projectId)
      found.set(projectId, (await childFolders(dir)).filter(isUuid).map((name) => p.join(dir, name)))
    }
    const users = this.users()
    const used = new Set(users.paths.map(users.folderOf))
    const claims = this.claim(found, users, used)
    try {
      if (claims.length) for (const path of users.paths) used.add(users.folderOf(await canonicalPathLater(path)))
      for (const { dir, repo, folders } of claims) await this.remove(dir, repo, folders.filter((path) => !used.has(users.folderOf(path))))
    } finally {
      for (const path of claims.flatMap((c) => c.folders)) this.d.removing.delete(p.basename(path))
    }
  }

  owned(path: string): boolean {
    const { paths } = realOs()
    const users = this.users()
    const real = canonicalPath(path)
    return users.ids.has(paths.path.basename(path)) || users.paths.some((used) => paths.inside(real, canonicalPath(used)))
  }

  private claim(found: ReadonlyMap<string, string[]>, users: FolderUsers, used: ReadonlySet<string | null>): Claim[] {
    const { path: p } = realOs().paths
    const root = this.d.host.worktreeRoot
    const realRoot = canonicalPath(root)
    const unstarted = new Set(this.d.unstarted())
    const claims: Claim[] = []
    for (const [projectId, all] of found) {
      const dir = p.join(root, projectId)
      const folders = all.filter((path) => !users.ids.has(p.basename(path)) && !unstarted.has(p.basename(path)) && !used.has(users.folderOf(path)))
      if (!folders.length) continue
      try {
        claims.push({ dir, repo: this.d.projects().registry.cwdOf(projectId), folders })
      } catch {
        console.error(`[worktree] kept ${folders.length} folder(s) in ${dir} that no session owns: no project ${projectId} is registered here`)
        continue
      }
      for (const path of folders) this.d.removing.set(p.basename(path), p.join(realRoot, projectId, p.basename(path)))
    }
    return claims
  }

  private async remove(dir: string, repo: string, folders: string[]): Promise<void> {
    const { files, paths } = realOs()
    const listed = new Set<string>()
    for (const w of await gitWorktreeList(repo)) listed.add(paths.key(await canonicalPathLater(w.path)))
    let kept = 0
    for (const path of folders) {
      const checkout = listed.has(paths.key(await canonicalPathLater(path))) || (await files.promises.lstat(paths.path.join(path, '.git')).then(() => true, () => false))
      if (checkout) {
        kept += 1
        continue
      }
      await gitWorktreeRemove(repo, path, { worktreeRoot: this.d.host.worktreeRoot, leftoverOnly: true }).then(
        () => console.error(`[worktree] removed ${path}: a worktree removal had left it part way, and no session owns it`),
        (e: unknown) => console.error(`[worktree] kept ${path}, which no session owns: ${errorMessage(e).trim()}`),
      )
    }
    if (kept) console.error(`[worktree] kept ${kept} folder(s) in ${dir} that no session owns: each is still a git checkout`)
  }

  private users(): FolderUsers {
    const { paths } = realOs()
    const { path: p } = paths
    const { host } = this.d
    const roots = [host.worktreeRoot, canonicalPath(host.worktreeRoot)]
    const rootOf = (path: string) => roots.find((r) => paths.inside(r, path))
    const stored = host.store.sessions.folders()
    const live = [...host.meta.values()].map((s) => s.worktree?.path)
    const starting = [...host.starting.values()].map((s) => s.cwd)
    return {
      ids: new Set([...stored.map((s) => s.id), ...host.meta.keys(), ...host.starting.keys()]),
      paths: [...new Set([...stored.flatMap((s) => [s.cwd, s.worktree]), ...live, ...starting])].filter((path): path is string => path != null && rootOf(path) !== undefined),
      folderOf: (path) => {
        const at = rootOf(path)
        return at === undefined ? null : p.join(...p.relative(paths.key(at), paths.key(path)).split(p.sep).slice(0, 2))
      },
    }
  }
}
