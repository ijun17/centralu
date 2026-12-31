import { errorMessage, isProjectId } from '@cc/protocol'
import { gitWorktreeRemove } from '../../dev-services/git-worktree.js'
import { canonicalPath, canonicalPathLater } from '../../dev-services/path-guard.js'
import { isUuid } from '../../kernel/uuid.js'
import { realOs } from '../../os/real.js'
import { rootAround } from './worktree-folder.js'
import type { SessionsModules } from '../other-modules.js'
import type { SessionCore } from '../session-core.js'

type LeftoverDeps = {
  readonly host: Pick<SessionCore, 'meta' | 'starting' | 'store'> & { readonly worktreeRoot: string }
  projects(): SessionsModules['projects']
  unstarted(): string[]
  readonly removing: Map<string, string>
}

type FolderUsers = { ids: Set<string>; paths: string[]; folderOf: (path: string) => string | null }

type Found = { projectId: string; dir: string; folders: { path: string; checkout: boolean }[] }

type Claim = { repo: string; path: string }

async function childFolders(dir: string): Promise<string[]> {
  const entries = await realOs().files.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.filter((e) => e.isDirectory()).map((e) => e.name)
}

export class LeftoverWorktrees {
  constructor(private readonly d: LeftoverDeps) {}

  async sweep(): Promise<void> {
    const found = await this.found()
    const users = this.users()
    const used = new Set(users.paths.map(users.folderOf))
    const claims = new Set(this.claim(found, users, used))
    const release = (claim: Claim) => {
      if (claims.delete(claim)) this.d.removing.delete(realOs().paths.path.basename(claim.path))
    }
    try {
      if (claims.size) for (const path of users.paths) used.add(users.folderOf(await canonicalPathLater(path)))
      for (const claim of claims) if (used.has(users.folderOf(claim.path))) release(claim)
      for (const claim of claims) await this.remove(claim).finally(() => release(claim))
    } finally {
      claims.forEach(release)
    }
  }

  owned(path: string): boolean {
    const { paths } = realOs()
    const users = this.users()
    const real = canonicalPath(path)
    return users.ids.has(paths.path.basename(path)) || users.paths.some((used) => paths.inside(real, canonicalPath(used)))
  }

  private async found(): Promise<Found[]> {
    const { files, paths: { path: p } } = realOs()
    const root = this.d.host.worktreeRoot
    const found: Found[] = []
    for (const projectId of (await childFolders(root)).filter(isProjectId)) {
      const dir = p.join(root, projectId)
      const folders: Found['folders'] = []
      for (const path of (await childFolders(dir)).filter(isUuid).map((name) => p.join(dir, name))) {
        folders.push({ path, checkout: await files.promises.lstat(p.join(path, '.git')).then(() => true, () => false) })
      }
      found.push({ projectId, dir, folders })
    }
    return found
  }

  private claim(found: readonly Found[], users: FolderUsers, used: ReadonlySet<string | null>): Claim[] {
    const { path: p } = realOs().paths
    const realRoot = canonicalPath(this.d.host.worktreeRoot)
    const unstarted = new Set(this.d.unstarted())
    const claims: Claim[] = []
    for (const { projectId, dir, folders } of found) {
      const unowned = folders.filter(({ path }) => !users.ids.has(p.basename(path)) && !unstarted.has(p.basename(path)) && !used.has(users.folderOf(path)))
      if (!unowned.length) continue
      const kept = (count: number, why: string) => console.error(`[worktree] kept ${count} folder(s) in ${dir} that no session owns: ${why}`)
      let repo: string
      try {
        repo = this.d.projects().registry.cwdOf(projectId)
      } catch {
        kept(unowned.length, `no project ${projectId} is registered here`)
        continue
      }
      const partWay = unowned.filter((f) => !f.checkout)
      if (partWay.length < unowned.length) kept(unowned.length - partWay.length, 'each is still a git checkout')
      for (const { path } of partWay) {
        claims.push({ repo, path })
        this.d.removing.set(p.basename(path), p.join(realRoot, projectId, p.basename(path)))
      }
    }
    return claims
  }

  private async remove({ repo, path }: Claim): Promise<void> {
    if (!realOs().files.existsSync(path)) return
    await gitWorktreeRemove(this.d.projects().files.madeHere(path).at(repo), path, { worktreeRoot: this.d.host.worktreeRoot, leftoverOnly: true }).then(
      () => console.error(`[worktree] removed ${path}: a worktree removal had left it part way, and no session owns it`),
      (e: unknown) => console.error(`[worktree] kept ${path}, which no session owns: ${errorMessage(e).trim()}`),
    )
  }

  private users(): FolderUsers {
    const { paths } = realOs()
    const { path: p } = paths
    const { host } = this.d
    const rootOf = (path: string) => rootAround(host.worktreeRoot, path)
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
