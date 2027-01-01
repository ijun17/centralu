import { APP_SLUG, errorMessage } from '@cc/protocol'
import { gitIgnoredPaths, gitRevParse, isRepo, type GitIn } from '../../dev-services/git.js'
import { gitWorkOutOfStatus } from '../../dev-services/git-hidden-work.js'
import { gitWorktreeDirty, gitWorktreeList, type Worktree } from '../../dev-services/git-worktree.js'
import { uncommittedWork } from '../../kernel/tool-answers.js'
import { canonicalKey } from '../../dev-services/path-guard.js'
import { jsonObject } from '../../kernel/json-value.js'
import { realOs } from '../../os/real.js'
import type { SessionsModules } from '../other-modules.js'
import type { SessionCore } from '../session-core.js'
import { startingWorktreeKey } from '../session-facts.js'
import type { LeftBehind } from '../start-facts.js'
import { worktreeFolderState } from './worktree-folder.js'

type StartingWorktree = { projectId: string; branch: string; base: string; branchWasThere: boolean; removing?: true }

function startingWorktree(text: string | null): StartingWorktree | null {
  const { projectId, branch, base, branchWasThere, removing } = jsonObject(text)
  if (typeof projectId !== 'string' || typeof branch !== 'string' || typeof base !== 'string') return null
  return { projectId, branch, base, branchWasThere: branchWasThere !== false, ...(removing === true ? { removing } : {}) }
}

export const ownBranch = (sessionId: string) => `${APP_SLUG}/${sessionId.slice(0, 8)}`

const IGNORED_NAMED = 50
const CHANGED_MEANWHILE = 'holds files that changed after its removal began'

type UnstartedDeps = {
  readonly host: Pick<SessionCore, 'store'>
  projects(): SessionsModules['projects']
  pathFor(projectId: string, id: string): string
  owned(path: string): boolean
  holdingFolder(id: string, path: string, refused: (why: string) => void, remove: () => Promise<void>): Promise<void>
  discard(cwd: string, worktree: Worktree, keepBranch: boolean, recheck?: () => Promise<unknown>): Promise<LeftBehind[]>
}

export class UnstartedWorktrees {
  constructor(private readonly d: UnstartedDeps) {}

  note(id: string, start: StartingWorktree): void {
    this.d.host.store.settings.setAppSetting(startingWorktreeKey(id), JSON.stringify(start))
  }

  removing(id: string): void {
    const start = this.read(id)
    if (start) this.note(id, { ...start, removing: true })
  }

  forget(id: string): void {
    this.d.host.store.settings.deleteAppSetting(startingWorktreeKey(id))
  }

  ids(): string[] {
    return this.d.host.store.settings.settingKeys(startingWorktreeKey('')).map((key) => key.slice(startingWorktreeKey('').length))
  }

  async remove(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await this.removeOne(id).catch((e: unknown) => console.error(`[worktree] kept the worktree of ${id}, whose session never started: ${errorMessage(e).trim()}`))
    }
  }

  private read(id: string): StartingWorktree | null {
    return startingWorktree(this.d.host.store.settings.appSetting(startingWorktreeKey(id)))
  }

  private async removeOne(id: string): Promise<void> {
    const start = this.read(id)
    const path = start && this.d.pathFor(start.projectId, id)
    if (!start || !path || this.d.owned(path)) return this.forget(id)
    const refused = (why: string) => {
      throw new Error(`${path} ${why}`)
    }
    await this.d.holdingFolder(id, path, refused, () => this.removeHeld(id, start, path))
  }

  private async removeHeld(id: string, start: StartingWorktree, path: string): Promise<void> {
    const { projectId, branch, base } = start
    const cwd = this.d.projects().registry.cwdOf(projectId)
    const made = this.d.projects().files.madeHere(path)
    const repo = made.at(cwd)
    const { entry, tip } = await this.inGit(repo, path, branch)
    const neverMade = !entry && worktreeFolderState(realOs().paths.path.dirname(path)) === 'gone'
    const folder = neverMade ? 'gone' : worktreeFolderState(path)
    if (typeof folder === 'object') throw new Error(`${path} cannot be read (${folder.unreachable})`)
    if (folder === 'gone' && !entry && (tip === null || (!start.removing && branch !== ownBranch(id)))) return this.forget(id)
    const ignored = folder === 'present' ? await this.ignoredOnly(made, start, entry?.branch, tip) : []
    console.error(`[worktree] removing ${path}: its session never started, and it holds no work${ignored.length ? ` (ignored files that go with it: ${ignored.slice(0, IGNORED_NAMED).join(', ')}${ignored.length > IGNORED_NAMED ? ` and ${ignored.length - IGNORED_NAMED} more` : ''})` : ''}`)
    const recheck = async () => {
      const now = await this.inGit(repo, path, branch)
      await this.ignoredOnly(made, { ...start, removing: true }, now.entry?.branch, now.tip)
    }
    await this.d.discard(cwd, { path, branch }, start.branchWasThere || tip !== base, folder === 'present' ? recheck : undefined)
  }

  private async inGit(repo: GitIn, path: string, branch: string) {
    const entry = (await gitWorktreeList(repo)).find((w) => canonicalKey(w.path) === canonicalKey(path))
    return { entry, tip: (await isRepo(repo)) ? await gitRevParse(repo, `refs/heads/${branch}`) : null }
  }

  private async ignoredOnly(at: GitIn, { projectId, branch, base, removing }: StartingWorktree, on: string | null | undefined, tip: string | null): Promise<string[]> {
    const path = at.cwd
    if (removing && !realOs().files.existsSync(realOs().paths.path.join(path, '.git'))) {
      if (realOs().files.readdirSync(path).length === 0) return []
      throw new Error(`${path} holds files and is no git folder any more`)
    }
    if (on !== branch) throw new Error(`${path} is not on ${branch}`)
    if (tip !== base) throw new Error(`${path} may hold commits of its own on ${branch}`)
    const changes = removing ? (await at.run(['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').filter(Boolean) : []
    const uncommitted = removing
      ? changes.some((line) => !line.startsWith(' D ')) && CHANGED_MEANWHILE
      : uncommittedWork(await gitWorktreeDirty(at))
    const work = uncommitted || (await gitWorkOutOfStatus(at, base))
    if (work) throw new Error(`${path} ${work}`)
    const copied = this.d.host.store.projects.worktreeSetup(projectId)?.copyFiles ?? []
    const ignored = (await gitIgnoredPaths(at)).map((p) => p.replace(/\/$/, '')).filter((f) => !copied.includes(f) && !['node_modules', '.DS_Store'].includes(realOs().paths.path.basename(f)))
    if (changes.length && ignored.length) throw new Error(`${path} ${CHANGED_MEANWHILE}`)
    return ignored
  }
}
