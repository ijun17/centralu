import { APP_SLUG, errorMessage } from '@cc/protocol'
import { git, gitIgnoredPaths, gitRevParse } from '../../dev-services/git.js'
import { gitWorkOutOfStatus, gitWorktreeDirty, gitWorktreeList, uncommittedWork, type Worktree } from '../../dev-services/git-worktree.js'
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

type UnstartedDeps = {
  readonly host: Pick<SessionCore, 'store'>
  projects(): SessionsModules['projects']
  pathFor(projectId: string, id: string): string
  owned(path: string): boolean
  discard(cwd: string, worktree: Worktree, projectId: string, keepBranch: boolean): Promise<LeftBehind[]>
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

  has(id: string): boolean {
    return this.d.host.store.settings.appSetting(startingWorktreeKey(id)) !== null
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
    const { projectId, branch, base } = start
    const cwd = this.d.projects().registry.cwdOf(projectId)
    const entry = (await gitWorktreeList(cwd)).find((w) => canonicalKey(w.path) === canonicalKey(path))
    const neverMade = !entry && worktreeFolderState(realOs().paths.path.dirname(path)) === 'gone'
    const folder = neverMade ? 'gone' : worktreeFolderState(path)
    if (typeof folder === 'object') throw new Error(`${path} cannot be read (${folder.unreachable})`)
    const tip = await gitRevParse(cwd, `refs/heads/${branch}`)
    if (folder === 'gone' && !entry && (tip === null || (!start.removing && branch !== ownBranch(id)))) return this.forget(id)
    const ignored = folder === 'present' ? await this.ignoredOnly(path, start, entry?.branch, tip) : []
    const left = await this.d.discard(cwd, { path, branch }, projectId, start.branchWasThere || tip !== base)
    if (!left.length) console.error(`[worktree] removed ${path}: its session never started, and it held no work${ignored.length ? ` (ignored files that went with it: ${ignored.slice(0, IGNORED_NAMED).join(', ')}${ignored.length > IGNORED_NAMED ? ` and ${ignored.length - IGNORED_NAMED} more` : ''})` : ''}`)
  }

  private async ignoredOnly(path: string, { projectId, branch, base, removing }: StartingWorktree, on: string | null | undefined, tip: string | null): Promise<string[]> {
    if (removing && !realOs().files.existsSync(realOs().paths.path.join(path, '.git'))) {
      if (realOs().files.readdirSync(path).length === 0) return []
      throw new Error(`${path} holds files and is no git folder any more`)
    }
    if (on !== branch) throw new Error(`${path} is not on ${branch}`)
    if (tip !== base) throw new Error(`${path} may hold commits of its own on ${branch}`)
    const at = this.d.projects().files.workspace(projectId, path).git
    const uncommitted = removing
      ? (await git(at, ['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').some((line) => line !== '' && !line.startsWith(' D ')) && 'holds files that changed after its removal began'
      : uncommittedWork(await gitWorktreeDirty(at))
    const work = uncommitted || (await gitWorkOutOfStatus(at, base))
    if (work) throw new Error(`${path} ${work}`)
    const copied = this.d.host.store.projects.worktreeSetup(projectId)?.copyFiles ?? []
    return (await gitIgnoredPaths(at)).map((p) => p.replace(/\/$/, '')).filter((f) => !copied.includes(f) && !['node_modules', '.DS_Store'].includes(realOs().paths.path.basename(f)))
  }
}
