import { errorMessage, isProjectId, type RpcResult, type WorktreeChoice } from '@cc/protocol'
import { gitWorkHiddenFromStatus } from '../../dev-services/git-hidden-work.js'
import { gitCommitsOnlyHere, gitLinkOf, gitOwnerOf, gitWorktreeDirty, gitWorktreeList, gitWorktreeRemove, worktreeToRemove } from '../../dev-services/git-worktree.js'
import { lossesText, type Losses } from '../../kernel/tool-answers.js'
import { canonicalPath } from '../../dev-services/path-guard.js'
import type { GitIn } from '../../dev-services/git.js'
import { isUuid } from '../../kernel/uuid.js'
import { realOs } from '../../os/real.js'
import type { FolderUser } from '../session-access.js'
import type { WorktreeDeps } from './port.js'
import { rootAround } from './worktree-folder.js'
import { usedBy, type WorktreeSessions } from './worktree-sessions.js'

export type WorktreeStatus = NonNullable<RpcResult<'agents.worktreeStatus'>>

export type FolderEnd = { folder: 'deleted' } | { folder: 'stayed'; reason: string }

type Made = { id: string; projectId: string; path: string; checkout: string; place: boolean }

const stayed = (reason: string): FolderEnd => ({ folder: 'stayed', reason })

export class SessionFolders {
  constructor(
    private readonly d: WorktreeDeps,
    private readonly worktrees: Pick<WorktreeSessions, 'holdingFolder'>,
  ) {}

  madeFor(folder: string | null | undefined): Made | null {
    const paths = realOs().paths
    const p = paths.path
    if (!folder) return null
    const { worktreeRoot } = this.d.host
    const at = rootAround(worktreeRoot, folder) ? folder : canonicalPath(folder)
    const root = rootAround(worktreeRoot, at)
    if (root === undefined) return null
    const [first = '', id = '', name] = p.relative(root, at).split(p.sep)
    const path = p.join(root, first, id)
    if (!isUuid(id) || paths.key(canonicalPath(path)) !== paths.key(p.join(canonicalPath(root), first, id))) return null
    if (first === 'places') return name ? { id, projectId: id, path, checkout: p.join(path, name), place: true } : null
    return isProjectId(first) ? { id, projectId: first, path, checkout: path, place: false } : null
  }

  async status(sessionId: string): Promise<WorktreeStatus | null> {
    const { meta, store } = this.d.host
    const s = meta.get(sessionId) ?? store.trash.trashedSession(sessionId)?.session
    const made = this.madeFor(s?.folder)
    if (!s || !made || !realOs().files.existsSync(made.path)) return null
    const branch = s.worktree?.branch ?? (await this.gitIn(made.checkout).run(['branch', '--show-current']).catch(() => '')).trim()
    const stays = await this.stays(made, sessionId)
    return { path: made.checkout, branch, ...(await this.losses(made)), ...(stays ? { stays } : {}) }
  }

  end(folder: string | null | undefined, choice: WorktreeChoice | undefined): Promise<FolderEnd | null> {
    const made = choice === 'keep' ? null : this.madeFor(folder)
    if (!made) return Promise.resolve(null)
    return this.worktrees
      .holdingFolder(made.id, made.path, (why) => stayed(`it ${why}`), () => this.remove(made, choice === 'delete'))
      .catch((e: unknown): FolderEnd => {
        console.error(`[worktree] ${made.path} was not removed: ${errorMessage(e)}`)
        return stayed(errorMessage(e).trim())
      })
  }

  async endUnowned(folder: string, choice?: WorktreeChoice): Promise<void> {
    try {
      const made = this.madeFor(folder)
      const owned = made && this.d.host.store.sessions.folders().some((s) => s.id === made.id || s.projectId === made.id || realOs().paths.inside(made.path, s.cwd ?? s.worktree ?? ''))
      if (!owned) await this.end(folder, choice)
    } catch (e) {
      console.error(`[worktree] ${folder} stays, whether a session has it could not be read: ${errorMessage(e)}`)
    }
  }

  private async remove(made: Made, agreed: boolean): Promise<FolderEnd> {
    const { deletion } = this.d.modules().projects
    const withLosses = !(await deletion.putBack(made.id, made.path)) && agreed
    const there = realOs().files.existsSync(made.path)
    const stays = there ? await this.stays(made) : null
    if (stays) return stayed(stays)
    const lostAt = async (path: string) => {
      const lost = withLosses ? null : lossesText(await this.losses({ ...made, path, checkout: path + made.checkout.slice(made.path.length) }))
      return lost && `it ${lost}`
    }
    const lost = there ? await lostAt(made.path) : null
    if (lost) return stayed(lost)
    let gone = !there
    const aside = async () => {
      if (there) await deletion.moveAside(made.id, made.path, lostAt)
      gone = true
    }
    try {
      const repository = made.place ? null : await this.repositoryOf(made)
      if (made.place) await deletion.removePlace(made.id, aside)
      else if (repository === null) await aside()
      else await gitWorktreeRemove(repository, made.path, { worktreeRoot: this.d.host.worktreeRoot, remove: aside })
    } catch (e) {
      if (!gone) throw e
      console.error(`[worktree] ${made.path} is gone, but git or the project list may still name it: ${errorMessage(e)}`)
    }
    console.error(`[worktree] removed ${made.path}: the session that worked in it left`)
    return { folder: 'deleted' }
  }

  users(): FolderUser[] {
    return this.d.own().access.folderUsers()
  }

  inUse(made: Made, except?: string, users?: readonly FolderUser[]): string | null {
    return usedBy(this.d.own().access.usersInside(made.path, except, users))
  }

  private async stays(made: Made, except?: string): Promise<string | null> {
    const inUse = this.inUse(made, except)
    if (inUse) return `it ${inUse}`
    if (!made.place) {
      const kept = async (repository: GitIn | null) => void (repository && (await worktreeToRemove(repository, made.path, { worktreeRoot: this.d.host.worktreeRoot })))
      return this.repositoryOf(made).then(kept).then(() => null, (e: unknown) => errorMessage(e).trim())
    }
    const tree = (await gitWorktreeList(this.gitIn(made.checkout))).find((w) => !w.main && realOs().files.existsSync(w.path))
    const open = tree ? null : this.users().find((u) => u.projectId === made.id && u.id !== except)
    return tree ? `a worktree of it is at ${tree.path}` : open ? `“${open.name}” is a session of it` : null
  }

  private gitIn(folder: string): GitIn {
    return this.d.modules().projects.files.madeHere(folder)
  }

  private async repositoryOf(made: Made): Promise<GitIn | null> {
    const link = gitLinkOf(made.path)
    if (link === 'broken' || (link === 'none' && !this.d.host.store.projects.listProjects().some((p) => p.id === made.projectId && realOs().files.existsSync(p.path)))) return null
    const git = this.gitIn(made.path)
    return git.at((await gitOwnerOf(git)) ?? this.d.modules().projects.registry.cwdOf(made.projectId))
  }

  private async losses(made: Made): Promise<Losses> {
    const git = this.gitIn(made.checkout)
    const beside = made.place && realOs().files.readdirSync(made.path).length > 1
    const read = beside || gitLinkOf(made.checkout) === 'none' ? null : await Promise.all([gitWorktreeDirty(git), gitWorkHiddenFromStatus(git), gitCommitsOnlyHere(git, made.place)]).catch(() => null)
    const [files, hidden, count] = read ?? []
    if (!files || hidden || count == null) return { dirty: true, changedFiles: 0, unknown: true }
    return { ...files, ...(count ? { commits: { count, on: made.place ? 'no_remote' : 'no_branch' } } : {}) }
  }
}
