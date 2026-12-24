import type { SessionArchive } from '../sub-modules.js'
import type { SessionAccess } from '../session-access.js'
import { branchWasThereKey, startingWorktreeKey } from '../session-facts.js'
import { basename, dirname, join } from 'node:path'
import { lstatSync, statSync } from 'node:fs'
import type { ForkNote, SessionTexts } from '../session-texts.js'
import { leftText, type LeftBehind, type StartFailed } from '../start-facts.js'
import {
  APP_SLUG,
  isProjectId,
  isSessionId,
  errorMessage,
  GIT_WRITE_TIMEOUT_MS,
} from '@cc/protocol'
import { asObj, jsonObject } from '../../kernel/json-value.js'
import { gitIgnoredEntries, gitStatusFiles, gitSummary, gitRevParse, type GitIn } from '../../dev-services/git.js'
import {
  gitBranchDelete,
  gitWorktreeAdd,
  resolveForkBase,
  type ForkFound,
  gitValidBranchName,
  type Worktree,
  gitWorktreeRemove,
  gitWorktreeList,
  gitUnpublishedCommits,
  gitWorktreeDirty,
  gitBranchRemote,
  gitFetchBranch,
  gitRemoteTips,
  uncommittedWork,
  UNPUBLISHED_UNKNOWN,
} from '../../dev-services/git-worktree.js'
import {
  copyTree,
  dropEscapingLinks,
  prepareCopyTarget,
  resolveExisting,
} from '../../dev-services/fs.js'
import { canonicalKey, canonicalPath, isMissingPathError } from '../../dev-services/path-guard.js'
import { prepareWorktreeDependencies } from './worktree-dependencies.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { durationText } from '../../timing.js'
import { realOs } from '../../os/real.js'
import { isUuid } from '../../kernel/uuid.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

const SETUP_TIMEOUT_MS = 90_000
const PROVISION_MS = 150_000

function sessionNames(sessions: readonly { name: string }[]): string {
  return sessions.map((s) => `"${s.name}"`).join(', ')
}

export type ForkBase = Omit<ForkFound, 'fact'> & { note: string }

type Found = Omit<ForkFound, 'fact'> & { fact: ForkNote }

type TakenBranch = Found & { sha: string; existing: boolean }

function worktreeFolderState(path: string): 'present' | 'gone' | { unreachable: string } {
  try {
    lstatSync(path)
    return 'present'
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') return { unreachable: `${code ?? 'error'}: ${errorMessage(e)}` }
  }
  const parent = dirname(path)
  try {
    if (statSync(parent).isDirectory()) return 'gone'
    return { unreachable: `${parent} is not a folder` }
  } catch (e) {
    return { unreachable: `${parent} cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'}), so the folder may be on a volume that is not mounted` }
  }
}

type StartingWorktree = { projectId: string; branch: string; base: string; branchWasThere: boolean; removing?: true }

function startingWorktree(text: string | null): StartingWorktree | null {
  const { projectId, branch, base, branchWasThere, removing } = jsonObject(text)
  if (typeof projectId !== 'string' || typeof branch !== 'string' || typeof base !== 'string') return null
  return { projectId, branch, base, branchWasThere: branchWasThere !== false, ...(removing === true ? { removing } : {}) }
}

const ownBranch = (sessionId: string) => `${APP_SLUG}/${sessionId.slice(0, 8)}`

function childFolders(dir: string): string[] {
  try {
    return realOs().files.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

export type WorktreeStatus = { path: string; branch: string; dirty: boolean; changedFiles: number; more?: true; unknown?: true }

export type WorktreeHost = Pick<SessionCore, 'meta' | 'store'> & { readonly sessionTexts: Pick<SessionTexts, 'forkNote'>; readonly worktreeRoot: string }

export type WorktreeOwn = {
  readonly access: Pick<SessionAccess, 'sessionsInside'>
  readonly archive: Pick<SessionArchive, 'trash'>
}

export class WorktreeSessions {
  constructor(
    private readonly host: WorktreeHost,
    private readonly own: () => WorktreeOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  async createWorktree(
    params: { cwd: string; projectId: string; askedBy?: string; worktreeBranch?: string; worktreeBase?: string },
    id: string,
  ): Promise<{ worktree: Worktree; setupProblems: string[]; base: ForkBase; branchWasThere: boolean }> {
    let worktree: Worktree
    let base: ForkBase
    const repo = this.modules().projects.files.workspace(params.projectId, params.cwd).git
    const summary = await gitSummary(repo)
    if (!summary.isRepo || summary.denied) {
      throw rpcError(summary.denied ? 'Cannot read this git repository — grant folder access and try again' : 'Worktrees need a git repository. This directory is not one.')
    }
    const path = this.worktreePathFor(params.projectId, id)
    const untrusted = repo.trusted ? null : this.modules().projects.registry.trustGate(params.askedBy ?? null, params.projectId, 'checking out a worktree')
    if (untrusted) throw rpcError(untrusted, 'refused', { data: { reason: 'untrusted_project' } })
    const requested = params.worktreeBranch?.trim()
    if (requested && !(await gitValidBranchName(requested))) {
      throw rpcError(`Not a valid branch name: ${requested}`)
    }
    const branch = requested || ownBranch(id)
    const asked = params.worktreeBase?.trim()
    const askedSha = asked ? await gitRevParse(params.cwd, asked) : null
    if (asked && !askedSha) {
      throw rpcError(`Not a branch in this repository: ${asked}`)
    }
    const trunk = params.projectId ? this.modules().projects.registry.trunkOf(params.projectId) : null
    let taken: TakenBranch | null = null
    try {
      taken = requested ? await this.takeBranch(repo, params.projectId, branch) : null
      const found: Found = taken ?? (asked && askedSha
        ? { sha: askedSha, ref: asked, fact: { how: 'asked', ref: asked, sha: askedSha } }
        : await resolveForkBase(repo, trunk))
      const { fact, ...where } = found
      const forkBase: ForkBase = { ...where, note: this.host.sessionTexts.forkNote(fact) }
      if (!asked && forkBase.ref === 'HEAD') console.error(`[worktree] forking from HEAD: ${forkBase.note}`)
      const from = taken && !taken.existing ? taken.ref : forkBase.sha ?? undefined
      const starting: StartingWorktree = { projectId: params.projectId, branch, base: forkBase.sha ?? '', branchWasThere: taken?.existing === true }
      this.host.store.settings.setAppSetting(startingWorktreeKey(id), JSON.stringify(starting))
      worktree = await gitWorktreeAdd(repo, path, branch, from, taken?.existing)
      if (forkBase.sha) worktree = { ...worktree, base: forkBase.sha }
      if (taken?.existing) this.host.store.settings.setAppSetting(branchWasThereKey(id), branch)
      base = forkBase
    } catch (err) {
      const stderr = asObj(err).stderr
      const cause = (typeof stderr === 'string' ? stderr : errorMessage(err)).trim()
      throw rpcError(`Could not create the worktree: ${cause}`, 'internal', { data: { step: 'worktree', cause, left: [] } satisfies StartFailed })
    }
    let setupProblems: string[]
    try {
      setupProblems = await this.provisionWorktree(params.cwd, worktree, params.projectId, repo.trusted)
    } catch (err) {
      const left = await this.discardNewWorktree(params.cwd, worktree, params.projectId, taken?.existing)
      const cause = errorMessage(err)
      throw rpcError(`Could not set up the worktree: ${cause}${left.length ? ` (${leftText(left)})` : ''}`, 'internal', { data: { step: 'worktree_setup', cause, left } satisfies StartFailed })
    }
    return { worktree, setupProblems, base, branchWasThere: taken?.existing === true }
  }

  private async takeBranch(repo: GitIn, projectId: string, branch: string): Promise<TakenBranch | null> {
    const cwd = repo.cwd
    const remote = await gitBranchRemote(cwd, branch)
    const fetched = !remote ? { why: null } : await gitFetchBranch(repo, remote, branch)
    const onRemote = 'sha' in fetched ? fetched.sha : null
    const there = `${remote}/${branch}`
    const local = await gitRevParse(cwd, `refs/heads/${branch}`)
    if (!local) return onRemote ? { sha: onRemote, ref: there, existing: false, fact: { how: 'fetched', there, sha: onRemote } } : null
    const trunk = this.modules().projects.registry.trunkOf(projectId) ?? 'HEAD'
    const pushed = remote ? await gitRemoteTips(cwd, remote, branch) : []
    const unpushed = onRemote && onRemote !== local ? await gitUnpublishedCommits(cwd, local, branch, trunk, pushed) : 0
    if (unpushed !== 0) {
      throw rpcError(`The local ${branch} has ${unpushed ?? 'an unknown number of'} commit(s) that ${there} does not, so it was not moved to ${there}. Push or remove them, then start again.`)
    }
    await this.freeBranch(cwd, projectId, branch, trunk, pushed)
    if (!onRemote) return { sha: local, ref: branch, existing: true, fact: { how: 'local', branch, sha: local, why: 'why' in fetched ? fetched.why : null }, ...(remote ? { unfetched: true as const } : {}) }
    if (onRemote === local) return { sha: local, ref: branch, existing: true, fact: { how: 'asRemote', branch, there, sha: local } }
    await repo.run(['branch', '--force', branch, onRemote], { timeout: GIT_WRITE_TIMEOUT_MS })
    return { sha: onRemote, ref: there, existing: true, fact: { how: 'fetched', there, sha: onRemote, moved: { branch, was: local } } }
  }

  private async freeBranch(cwd: string, projectId: string, branch: string, trunk: string, pushed: string[]): Promise<void> {
    const holder = (await gitWorktreeList(cwd)).find((w) => w.branch === branch)
    if (!holder) return
    const where = `${branch} is checked out at ${holder.path}`
    const id = basename(holder.path)
    const live = this.host.meta.get(id)
    if (live) throw rpcError(`${where}, a folder named for the session "${live.name}", which is not archived. Delete that session first, or start on another branch.`)
    const archived = isSessionId(id) ? this.host.store.trash.trashedSession(id) : null
    const recorded = archived?.record.projectId === projectId ? archived.session.worktree?.path : undefined
    if (!archived || !recorded || canonicalKey(recorded) !== canonicalKey(holder.path)) {
      throw rpcError(`${where}, which is not the worktree of an archived session, so it was left alone. Remove it there, or start on another branch.`)
    }
    const kept = (why: string) => rpcError(`${where}, the worktree of the archived session "${archived.session.name}", which ${why}. Nothing was removed: start on another branch.`)
    const sid = archived.session.id
    if (this.worktreeCleanup.has(sid) || this.own().archive.trash.archiveBusy(sid)) throw kept('is being removed right now')
    this.worktreeCleanup.set(sid, canonicalPath(holder.path))
    try {
      const folder = worktreeFolderState(holder.path)
      if (typeof folder === 'object') throw kept(`cannot be read (${folder.unreachable})`)
      if (folder === 'present') {
        const state = await gitWorktreeDirty(this.modules().projects.files.workspace(projectId, holder.path).git)
        const uncommitted = uncommittedWork(state)
        if (uncommitted) throw kept(uncommitted)
        const head = await gitRevParse(holder.path, 'HEAD')
        const unpublished = head ? await gitUnpublishedCommits(cwd, head, branch, trunk, pushed) : null
        if (unpublished === null) throw kept(UNPUBLISHED_UNKNOWN)
        if (unpublished > 0) throw kept(`has ${unpublished} commit${unpublished === 1 ? '' : 's'} that no remote and not the trunk has`)
      }
      const occupants = this.own().access.sessionsInside(archived.session)
      if (occupants.length) throw kept(`has ${sessionNames(occupants)} working in it`)
      await gitWorktreeRemove(cwd, holder.path, { worktreeRoot: this.host.worktreeRoot })
    } finally {
      this.worktreeCleanup.delete(sid)
    }
    console.error(`[worktree] removed the archived session ${sid.slice(0, 8)}'s worktree at ${holder.path} to start a new one on ${branch}`)
  }

  sweepLeftoverWorktrees(): Promise<void> {
    const root = this.host.worktreeRoot
    const projects = childFolders(root)
      .filter(isProjectId)
      .map((projectId) => ({ projectId, folders: childFolders(join(root, projectId)).filter(isUuid).map((name) => join(root, projectId, name)) }))
    return (async () => {
      for (const { projectId, folders } of projects) {
        const orphans = folders.filter((path) => !this.ownedFolder(path) && this.host.store.settings.appSetting(startingWorktreeKey(basename(path))) === null)
        if (!orphans.length) continue
        let repo: string
        try {
          repo = this.modules().projects.registry.cwdOf(projectId)
        } catch {
          console.error(`[worktree] kept ${orphans.length} folder(s) in ${join(root, projectId)} that no session owns: no project ${projectId} is registered here`)
          continue
        }
        for (const path of orphans) {
          if (this.ownedFolder(path) || !realOs().files.existsSync(path)) continue
          await gitWorktreeRemove(repo, path, { worktreeRoot: root, leftoverOnly: true }).then(
            () => console.error(`[worktree] removed ${path}: a worktree removal had left it part way, and no session owns it`),
            (e: Error) => console.error(`[worktree] kept ${path}, which no session owns: ${e.message.trim()}`),
          )
        }
      }
    })()
  }

  unstarted(): string[] {
    return this.host.store.settings.settingKeys(startingWorktreeKey('')).map((key) => key.slice(startingWorktreeKey('').length))
  }

  async removeUnstarted(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await this.removeOneUnstarted(id).catch((e: unknown) => console.error(`[worktree] kept the worktree of ${id}, whose session never started: ${errorMessage(e).trim()}`))
    }
  }

  private async removeOneUnstarted(id: string): Promise<void> {
    const { settings, projects } = this.host.store
    const start = startingWorktree(settings.appSetting(startingWorktreeKey(id)))
    const path = start && this.worktreePathFor(start.projectId, id)
    if (!start || !path || this.ownedFolder(path)) return settings.deleteAppSetting(startingWorktreeKey(id))
    const { projectId, branch, base } = start
    const cwd = this.modules().projects.registry.cwdOf(projectId)
    const folder = worktreeFolderState(path)
    if (typeof folder === 'object') throw new Error(`${path} cannot be read (${folder.unreachable})`)
    const entry = (await gitWorktreeList(cwd)).find((w) => canonicalKey(w.path) === canonicalKey(path))
    if (!start.removing && folder === 'gone' && !entry && branch !== ownBranch(id)) return settings.deleteAppSetting(startingWorktreeKey(id))
    const tip = await gitRevParse(cwd, `refs/heads/${branch}`)
    let ignored: string[] = []
    const partWay = start.removing === true
    if (folder === 'present' && !(partWay && !realOs().files.existsSync(join(path, '.git')))) {
      if (entry?.branch !== branch) throw new Error(`${path} is not on ${branch}`)
      if (tip !== base || (await gitRevParse(path, 'HEAD')) !== base) throw new Error(`${path} may hold commits of its own on ${branch}`)
      const { git } = this.modules().projects.files.workspace(projectId, path)
      const uncommitted = partWay
        ? (await gitStatusFiles(git)).some((f) => f.status !== 'D') && 'holds files that changed after its removal began'
        : uncommittedWork(await gitWorktreeDirty(git))
      if (uncommitted) throw new Error(`${path} ${uncommitted}`)
      const copied = projects.worktreeSetup(projectId)?.copyFiles ?? []
      ignored = (await gitIgnoredEntries(git)).map((e) => e.path.replace(/\/$/, '')).filter((f) => !copied.includes(f) && basename(f) !== 'node_modules')
    }
    const left = await this.discardNewWorktree(cwd, { path, branch }, projectId, start.branchWasThere || tip !== base)
    if (!left.length) console.error(`[worktree] removed ${path}: its session never started, and it held no work${ignored.length ? ` (ignored files that went with it: ${ignored.join(', ')})` : ''}`)
  }

  private ownedFolder(path: string): boolean {
    const id = basename(path)
    if (this.host.meta.has(id) || this.host.store.trash.isTrashed(id)) return true
    const roots = [this.host.worktreeRoot, canonicalPath(this.host.worktreeRoot)]
    const real = canonicalPath(path)
    const sessions = [...this.host.meta.values(), ...this.host.store.sessions.readSessions('1 = 1')]
    return sessions.some((s) => {
      if (s.id === id) return true
      const used = [s.worktree?.path, this.host.store.sessions.sessionCwd(s.id)]
      return used.some((p) => p != null && roots.some((r) => realOs().paths.inside(r, p)) && realOs().paths.inside(real, canonicalPath(p)))
    })
  }

  async discardNewWorktree(cwd: string, worktree: Worktree, projectId: string, keepBranch = false): Promise<LeftBehind[]> {
    const { settings } = this.host.store
    const starting = startingWorktreeKey(basename(worktree.path))
    const start = startingWorktree(settings.appSetting(starting))
    if (start) settings.setAppSetting(starting, JSON.stringify({ ...start, removing: true }))
    const left: LeftBehind[] = []
    await gitWorktreeRemove(cwd, worktree.path, { worktreeRoot: this.host.worktreeRoot }).catch((e: unknown) => left.push({ what: 'worktree', name: worktree.path, cause: errorMessage(e).trim() }))
    if (keepBranch) settings.deleteAppSetting(branchWasThereKey(basename(worktree.path)))
    else await gitBranchDelete(this.modules().projects.files.workspace(projectId, cwd).git, worktree.branch).catch((e: unknown) => left.push({ what: 'branch', name: worktree.branch, cause: errorMessage(e).trim() }))
    if (left.length) console.error(`[worktree] a worktree made for a session that never started was not removed: ${leftText(left)}`)
    else settings.deleteAppSetting(starting)
    return left
  }

  private worktreePathFor(projectId: string, sessionId: string): string {
    if (!isProjectId(projectId)) throw rpcError(`Not a project id: ${projectId}`)
    if (!isSessionId(sessionId)) throw rpcError(`Not a session id: ${sessionId}`)
    return join(this.host.worktreeRoot, projectId, sessionId)
  }

  private async provisionWorktree(projectCwd: string, worktree: Worktree, projectId: string, trusted: boolean): Promise<string[]> {
    const until = Date.now() + PROVISION_MS
    const setup = this.host.store.projects.worktreeSetup(projectId) ?? { copyFiles: [], command: '' }
    const problems: string[] = []
    const problem = (line: string) => {
      console.error(`[worktree] ${line}`)
      problems.push(line)
    }

    for (const f of setup.copyFiles) {
      let src: string
      try {
        src = await resolveExisting(projectCwd, f)
      } catch (err) {
        if (isMissingPathError(err)) problem(`copy skipped (missing): ${f}`)
        else problem(`copy refused: ${f} — ${errorMessage(err)}`)
        continue
      }

      let dst: string
      try {
        dst = await prepareCopyTarget(worktree.path, f)
      } catch (err) {
        problem(`copy refused (bad target): ${f} — ${errorMessage(err)}`)
        continue
      }
      try {
        await copyTree(src, dst, { links: { from: projectCwd, to: worktree.path } })
      } catch (err) {
        problem(`copy failed: ${f} — ${errorMessage(err)}`)
      }
      const landed = await dropEscapingLinks(worktree.path, dst, projectCwd).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return []
        throw err
      })
      for (const gone of landed) {
        problem(`link dropped (points outside the worktree): ${gone}`)
      }
    }

    const deps = await prepareWorktreeDependencies(projectCwd, worktree.path, { trusted, until }).catch((err: Error) => [
      `dependencies skipped (${worktree.branch}): ${err.message}`,
    ])
    for (const line of deps) problem(line)

    if (!setup.command) return problems
    const timeoutMs = Math.min(SETUP_TIMEOUT_MS, until - Date.now())
    if (timeoutMs <= 0) {
      problem(`setup command not run, as the worktree's setup had no time left: ${setup.command}`)
      return problems
    }
    const index = [...this.host.meta.values()].filter((s) => s.projectId === projectId && s.worktree).length + 1
    const ran = await realOs().processes.runShell(setup.command, {
      cwd: worktree.path,
      timeoutMs,
      contained: false,
      env: { ...process.env, CENTRALU_WORKTREE: worktree.branch, CENTRALU_WORKTREE_INDEX: String(index) },
    })
    if (ran.code === 0 && !ran.ended) {
      console.error(`[worktree] setup ok (${worktree.branch}): ${setup.command}`)
    } else {
      const why = ran.ended ? `it did not finish within ${durationText(timeoutMs)}` : `exit ${String(ran.code ?? ran.signal)}`
      const stderr = ran.stderr.toString('utf8')
      console.error(`[worktree] setup failed (${worktree.branch}): ${why}\n${stderr.slice(0, 2000)}`)
      const tail = stderr.trim().split('\n').slice(-3).join(' / ').slice(-300)
      problems.push(`setup command failed: ${setup.command} — ${why}${tail ? ` (${tail})` : ''}`)
    }
    return problems
  }

  readonly worktreeCleanup = new Map<string, string>()

  async worktreeStatus(sessionId: string): Promise<WorktreeStatus | null> {
    const m = this.host.meta.get(sessionId)
    if (!m?.worktree) return null
    const state = await gitWorktreeDirty(this.modules().projects.files.workspace(m.projectId, m.worktree.path).git).catch(() => ({
      dirty: true,
      changedFiles: 0,
      unknown: true as const,
    }))
    return { ...m.worktree, ...state }
  }

  worktreeCleanupBlocks(sessionId: string): boolean {
    if (this.worktreeCleanup.size === 0) return false
    if (this.worktreeCleanup.has(sessionId)) return true
    const cwd = this.host.store.sessions.sessionCwd(sessionId) ?? this.host.meta.get(sessionId)?.worktree?.path
    if (!cwd) return false
    const path = canonicalPath(cwd)
    for (const folder of this.worktreeCleanup.values()) if (realOs().paths.inside(folder, path)) return true
    return false
  }
}
