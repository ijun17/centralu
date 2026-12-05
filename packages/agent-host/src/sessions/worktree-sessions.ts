import { saveWorktreeRecovery, clearRecoveredBranchMark, worktreeRecoveryDir, type WorktreeRecovery } from '../dev-services/worktree-recovery.js'
import { AgentRunWait } from './app-agents.js'
import { withoutStop } from '../tool-answers.js'
import { basename, dirname, join } from 'node:path'
import { lstatSync, statSync } from 'node:fs'
import type { SessionTexts } from './session-texts.js'
import { leftText, startFailedIn, worktreeRefused, type ArchivedKept, type LeftBehind, type StartFailed } from './start-facts.js'
import type {
  BackgroundTask,
  NormalizedEvent,
  PermissionPreset,
  SessionInfo,
} from '@cc/protocol'
import {
  APP_SLUG,
  frameField,
  isProjectId,
  isSessionId,
  atRest,
  workTasks,
  errorMessage,
} from '@cc/protocol'
import type { SessionHandle } from '../adapters/contract.js'
import { asObj } from '../json-value.js'
import type { Store } from '../dev-services/store.js'
import { inTurn } from '../idle.js'
import { gitSummary, gitRevParse } from '../dev-services/git.js'
import { gitWrite } from '../dev-services/git-write.js'
import {
  gitBranchDelete,
  gitWorktreeAdd,
  resolveForkBase,
  type ForkBase,
  gitValidBranchName,
  type Worktree,
  gitWorktreeRemove,
  gitWorktreePrune,
  gitWorktreeList,
  gitBranchAhead,
  gitUnpublishedCommits,
  gitWorktreeDirty,
  gitBranchRemote,
  gitFetchBranch,
  gitRemoteTips,
  UNTRUSTED_NO_FETCH,
} from '../dev-services/git-worktree.js'
import {
  copyTree,
  dropEscapingLinks,
  prepareCopyTarget,
  resolveExisting,
} from '../dev-services/fs.js'
import { canonicalKey, canonicalPath, isInside, isMissingPathError } from '../dev-services/path-guard.js'
import { prepareWorktreeDependencies } from '../dev-services/worktree-dependencies.js'
import { RestartPolicy } from './restart-policy.js'
import { rpcError } from '../rpc-error.js'
import { durationText, sleep } from '../timing.js'
import { realOs } from '../os/real.js'
import { isUuid } from '../uuid.js'
import { Starred } from './starred.js'

/** How long a project's setup command may run in a new worktree, within what its provisioning has left */
const SETUP_TIMEOUT_MS = 90_000
/**
 * How long a new worktree's provisioning (copied files, dependencies, setup command) may take in all: with the worktree's
 * creation and the session's start it stays inside the Codex bridge's 280 seconds for the start's call, past which the caller
 * cannot be told whether its child exists. A copy of dependencies after a failed install is not cut short: the
 * install leaves it room (`COPY_RESERVE_MS`).
 */
const PROVISION_MS = 150_000

/**
 * How long deleting a hub's child waits for a turn the hub just stopped to end (#1161 item 3): an interrupt reaches the
 * tool at once, and its turn's end comes a moment later. Past it the worktree stays, said as such.
 */
const STOPPING_WAIT_MS = 10_000

/**
 * A worktree session started on a branch that was there before it (#1662), by session id: its cleanup keeps that branch,
 * which is the person's (a pull request's, the trunk). An app setting, so a build before it reads nothing new and the
 * store needs no step; it goes with the session when it is deleted for good.
 */
export const branchWasThereKey = (sessionId: string) => `worktree_branch_was_there:${sessionId}`

/** Sessions by name, quoted, for a refusal that names who is still in a worktree */
function sessionNames(sessions: readonly { name: string }[]): string {
  return sessions.map((s) => `"${s.name}"`).join(', ')
}

/** A branch a new worktree starts on that was there already (#1662): where it starts, and whether a local branch of that name exists */
type TakenBranch = ForkBase & { sha: string; existing: boolean }

/**
 * Whether a worktree folder is there, gone, or cannot be judged (#715). Gone means `lstat` failed with ENOENT and
 * the folder above it is there: an error of any other kind (EACCES, EIO), or a missing parent (a volume not mounted),
 * says nothing about the work inside, so the caller must not treat the folder as gone.
 */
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

/** The folders directly in `dir`, not links; none when it cannot be read */
function childFolders(dir: string): string[] {
  try {
    return realOs().files.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

/** The problems a partial setup names: the first 8, and how many more host.log holds (#841 item 3), for the person's line and the child's notice alike */
export function setupProblemsShown(problems: readonly string[]): { shown: readonly string[]; more: number } {
  const shown = problems.slice(0, 8)
  return { shown, more: problems.length - shown.length }
}

/** The line a new session shows when its worktree was set up only in part (#841 item 3); `problems` from `createWorktree` */
export function worktreeSetupNotice(problems: readonly string[]): string {
  const { shown, more } = setupProblemsShown(problems)
  return `This worktree was set up only in part (the setup is edited in the new-session window): ${shown.join('; ')}${more > 0 ? `; and ${more} more in host.log` : ''}. Files or dependencies the work needs may be missing.`
}


/**
 * What the worktree code reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields, so each is read when used, never kept.
 */
export type WorktreeHost = {
  readonly agentRuns: Map<string, AgentRunWait>
  archiveBusy: (sessionId: string) => boolean
  cwdOf: (projectId: string | null) => string
  gitTrust: (projectId: string | null) => { trusted: boolean; }
  readonly handles: Map<string, SessionHandle>
  readonly meta: Map<string, SessionInfo>
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
  projectTrusted: (projectId: string | null) => boolean
  trustGate: (callerId: string | null, projectId: string | null, boundary: string) => string | null
  readonly restartPolicy: RestartPolicy
  readonly sessionTexts: Pick<SessionTexts, 'workRunning' | 'forkNote'>
  readonly resuming: Map<string, Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean; }>>
  readonly running: Map<string, { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset; }>
  sessionsInside: (target: SessionInfo) => SessionInfo[]
  readonly store: Store
  trashSession: (sessionId: string, removeWorktree?: boolean, removeExternal?: boolean, recovery?: WorktreeRecovery, fromCleanup?: boolean) => Promise<void>
  /** `SessionTrash.keptByStar`: read before anything of a starred session's worktree is touched */
  keptByStar: (sessionId: string) => boolean
  readonly trashing: Map<string, Promise<void>>
  trunkOf: (projectId: string) => string | null
  readonly worktreeRoot: string
}

/**
 * A worktree session's worktree (#428): checked out and set up for a new session (FR-2 option, #69, #407), and taken
 * apart when a started agent's session is cleaned up (#608, #647), its local work kept in the session archive. Moved out of the
 * session manager as it was; what it reaches of the manager is `WorktreeHost`.
 */
export class WorktreeSessions {
  constructor(private readonly host: WorktreeHost) {}

  /**
   * The worktree of a new worktree session (FR-2 option), checked out and set up before its adapter starts, with what
   * its setup could not do (#841 item 3): a copy skipped or refused, a link dropped, dependencies or the setup command
   * failing. The session still comes up on a half-set-up worktree (`provisionWorktree`); the caller tells the person.
   *
   * A step after the checkout that throws takes the new worktree and branch away again (#774): no session owns them yet,
   * so nothing would ever remove them.
   */
  async createWorktree(
    params: { cwd: string; projectId: string; askedBy?: string; worktreeBranch?: string; worktreeBase?: string },
    id: string,
  ): Promise<{ worktree: Worktree; setupProblems: string[]; base: ForkBase; branchWasThere: boolean }> {
    let worktree: Worktree
    let base: ForkBase
    const summary = await gitSummary(params.cwd, this.host.gitTrust(params.projectId))
    if (!summary.isRepo || summary.denied) {
      throw rpcError(summary.denied ? 'Cannot read this git repository — grant folder access and try again' : 'Worktrees need a git repository. This directory is not one.')
    }
    const path = this.worktreePathFor(params.projectId, id)
    /*
     * **Only in a trusted project (#407).** `git worktree add` checks every file out through the
     * repository's smudge filters and fires its `post-checkout` hook: the repository's own code,
     * before the person said the repository may run any. Why this refuses instead of checking
     * out with those turned off: `gitWorktreeAdd`. Nothing before this point ran the
     * repository's programs (the read above is locked for an untrusted project).
     */
    const untrusted = this.host.trustGate(params.askedBy ?? null, params.projectId, 'checking out a worktree')
    // The fact (`refused`, its reason) crosses a link, so a hub's agent is told it in the hub's words (design §10)
    if (untrusted) throw rpcError(untrusted, 'refused', { data: { reason: 'untrusted_project' } })
    /*
     * The person can set the branch name (#69) — because the branch name doubles as the session
     * name, it is effectively permanent. If not set, the session id's leading characters are used
     * (the session has no name yet, or the auto-name is applied later, and it can contain spaces
     * and unicode that would not work as a branch name). Validation is left to git itself — we do
     * not re-implement ref naming rules.
     */
    const requested = params.worktreeBranch?.trim()
    if (requested && !(await gitValidBranchName(requested))) {
      throw worktreeRefused(`Not a valid branch name: ${requested}`, { reason: 'bad_branch', branch: requested })
    }
    const branch = requested || `${APP_SLUG}/${id.slice(0, 8)}`
    /*
     * Where it forks from (#76). Order: **what was asked for -> the project's trunk as the remote has it (#1484) -> the local
     * trunk -> HEAD**. What was asked for comes first (user feedback, 2026-09-07: "there is no way to say where to fork a new
     * worker from"): the trunk is the project's default, not the answer for every case, and without a way to say "just this
     * one, from that branch" the only path left is swapping the branch in the original folder, which gives up the whole reason
     * for using worktrees. Asked for something that does not exist, it is **rejected:** silently falling back to HEAD would let
     * the person think it forked from that branch, and the mistake would not show until commits had piled up. A trunk that has
     * disappeared is stale configuration, not something asked for now, so it falls back to the next place (`resolveForkBase`)
     * and says so in the start answer.
     */
    const asked = params.worktreeBase?.trim()
    const askedSha = asked ? await gitRevParse(params.cwd, asked) : null
    if (asked && !askedSha) {
      throw worktreeRefused(`Not a branch in this repository: ${asked}`, { reason: 'no_base', base: asked })
    }
    const trunk = params.projectId ? this.host.trunkOf(params.projectId) : null
    /*
     * Where new work forks from when nothing was asked for (#1484): the trunk as the remote has it, fetched now, never the
     * checkout's HEAD, which is whatever branch the person left it on. What was asked for is forked as it is here.
     * `resolveForkBase` says what it could not do (no remote, a fetch that failed) in `note`, for the start answer.
     */
    // The baseline for merge detection (#69): the point where the branch forked off. Without it, a
    // freshly created branch would read as "merged" for no reason other than being an ancestor of
    // the trunk.
    let taken: TakenBranch | null = null
    try {
      // Inside: a repository git refuses to read throws here first (`isRepo`, #841), and is a worktree that could not be made
      taken = requested ? await this.takeBranch(params.cwd, params.projectId, branch) : null
      const forkBase: ForkBase = taken ?? (asked && askedSha
        ? { sha: askedSha, ref: asked, note: this.host.sessionTexts.forkNote({ how: 'asked', ref: asked, sha: askedSha }) }
        : await resolveForkBase(params.cwd, trunk, { trusted: this.host.projectTrusted(params.projectId) }))
      if (!asked && forkBase.ref === 'HEAD') console.error(`[worktree] forking from HEAD: ${forkBase.note}`)
      // Only on the remote: made from its remote-tracking ref by name, so the new branch tracks it
      const from = taken && !taken.existing ? taken.ref : forkBase.sha ?? undefined
      worktree = await gitWorktreeAdd(params.cwd, path, branch, from, { trusted: true }, taken?.existing)
      if (forkBase.sha) worktree = { ...worktree, base: forkBase.sha }
      if (taken?.existing) this.host.store.settings.setAppSetting(branchWasThereKey(id), branch)
      base = forkBase
    } catch (err) {
      // Centralu's own refusal (the branch is held or ahead) is already the fact
      if (startFailedIn(err)) throw err
      const stderr = asObj(err).stderr
      const cause = (typeof stderr === 'string' ? stderr : errorMessage(err)).trim()
      throw rpcError(`Could not create the worktree: ${cause}`, 'internal', { data: { step: 'worktree', cause, left: [] } satisfies StartFailed })
    }
    // Sets up the empty workspace (#69): copy files -> run the setup command. This order is exactly what VK
    // verified
    let setupProblems: string[]
    try {
      setupProblems = await this.provisionWorktree(params.cwd, worktree, params.projectId)
    } catch (err) {
      const left = await this.discardNewWorktree(params.cwd, worktree, params.projectId, taken?.existing)
      const cause = errorMessage(err)
      throw rpcError(`Could not set up the worktree: ${cause}${left.length ? ` (${leftText(left)})` : ''}`, 'internal', { data: { step: 'worktree_setup', cause, left } satisfies StartFailed })
    }
    return { worktree, setupProblems, base, branchWasThere: taken?.existing === true }
  }

  /**
   * A branch asked for that is already here or on the remote (#1662): a pull request's, handed to a new session. The
   * worktree starts on it as the remote has it, instead of `-b` failing on it ("already exists") or forking a second
   * branch of that name from the trunk. null when the branch is new, which forks as before.
   *
   * What holds the branch is freed only when nothing is lost by it, and otherwise refused with the reason:
   *   - checked out in an archived session's worktree: that worktree is removed when it has no uncommitted change and
   *     every commit of its own is on a remote or the trunk (as `deleteHubChild` asks);
   *   - checked out anywhere else (a session not archived, the project's folder, a worktree of the person's): refused;
   *   - a local branch behind the remote is moved to the remote's head; one with commits the remote lacks is refused.
   * Without a remote to read (none, or the fetch failed) the local branch is taken as it is, and the note says why.
   */
  private async takeBranch(cwd: string, projectId: string, branch: string): Promise<TakenBranch | null> {
    const remote = await gitBranchRemote(cwd, branch)
    const fetched = !remote ? { why: null }
      : !this.host.projectTrusted(projectId) ? { why: UNTRUSTED_NO_FETCH }
      : await gitFetchBranch(cwd, remote, branch)
    const onRemote = 'sha' in fetched ? fetched.sha : null
    const there = `${remote}/${branch}`
    const local = await gitRevParse(cwd, `refs/heads/${branch}`)
    if (!local) return onRemote ? { sha: onRemote, ref: there, existing: false, note: this.host.sessionTexts.forkNote({ how: 'fetched', there, sha: onRemote }) } : null
    // Every commit of the branch's that ever was on the remote, or is on the trunk, is not lost by moving it or by removing a worktree
    const trunk = this.host.trunkOf(projectId) ?? 'HEAD'
    const pushed = remote ? await gitRemoteTips(cwd, remote, branch) : []
    const unpushed = onRemote && onRemote !== local ? await gitUnpublishedCommits(cwd, local, branch, trunk, pushed) : 0
    if (unpushed !== 0) {
      throw worktreeRefused(
        `The local ${branch} has ${unpushed ?? 'an unknown number of'} commit(s) that ${there} does not, so it was not moved to ${there}. Push or remove them, then start again.`,
        { reason: 'branch_ahead', branch, there, commits: unpushed },
      )
    }
    await this.freeBranch(cwd, projectId, branch, trunk, pushed)
    if (!onRemote) return { sha: local, ref: branch, existing: true, note: this.host.sessionTexts.forkNote({ how: 'local', branch, sha: local, why: 'why' in fetched ? fetched.why : null }), ...(remote ? { unfetched: true as const } : {}) }
    if (onRemote === local) return { sha: local, ref: branch, existing: true, note: this.host.sessionTexts.forkNote({ how: 'asRemote', branch, there, sha: local }) }
    await gitWrite(cwd, ['branch', '--force', branch, onRemote])
    return { sha: onRemote, ref: there, existing: true, note: this.host.sessionTexts.forkNote({ how: 'fetched', there, sha: onRemote, moved: { branch, was: local } }) }
  }

  private branchWasThere(sessionId: string, branch: string): boolean {
    return this.host.store.settings.appSetting(branchWasThereKey(sessionId)) === branch
  }

  /** Frees `branch` from the worktree that has it checked out, when that is an archived session's and nothing is lost by it (`takeBranch`) */
  private async freeBranch(cwd: string, projectId: string, branch: string, trunk: string, pushed: string[]): Promise<void> {
    const holder = (await gitWorktreeList(cwd)).find((w) => w.branch === branch)
    if (!holder) return
    const where = `${branch} is checked out at ${holder.path}`
    const id = basename(holder.path)
    const live = this.host.meta.get(id)
    if (live) {
      throw worktreeRefused(`${where}, a folder named for the session "${live.name}", which is not archived. Delete that session first, or start on another branch.`, {
        reason: 'branch_in_session', branch, path: holder.path, session: live.name,
      })
    }
    const archived = isSessionId(id) ? this.host.store.trash.trashedSession(id) : null
    // Whose worktree it is, by the path and project the session recorded: where the folder sits under today's root does not decide it
    const recorded = archived?.record.projectId === projectId ? archived.session.worktree?.path : undefined
    if (!archived || !recorded || canonicalKey(recorded) !== canonicalKey(holder.path)) {
      throw worktreeRefused(`${where}, which is not the worktree of an archived session, so it was left alone. Remove it there, or start on another branch.`, {
        reason: 'branch_elsewhere', branch, path: holder.path,
      })
    }
    const kept = (why: string, fact: ArchivedKept) =>
      worktreeRefused(`${where}, the worktree of the archived session "${archived.session.name}", which ${why}. Nothing was removed: restore that session to keep its work, or start on another branch.`, {
        reason: 'branch_in_archived', branch, path: holder.path, session: archived.session.name, kept: fact,
      })
    /*
     * Held across the checks and the removal: the archive refuses a restore or a purge of a session whose worktree is
     * being removed (`trashOp`), and one already under way is not raced
     */
    const sid = archived.session.id
    if (this.worktreeCleanup.has(sid) || this.host.archiveBusy(sid)) throw kept('is being restored or removed right now', { why: 'busy' })
    this.worktreeCleanup.set(sid, canonicalPath(holder.path))
    try {
      const folder = worktreeFolderState(holder.path)
      if (typeof folder === 'object') throw kept(`cannot be read (${folder.unreachable})`, { why: 'unreadable', cause: folder.unreachable })
      if (folder === 'present') {
        const state = await gitWorktreeDirty(holder.path, this.host.gitTrust(projectId))
        if (state.unknown) throw kept('may hold uncommitted changes (they could not be read)', { why: 'changes_unknown' })
        if (state.dirty) throw kept(`holds ${state.changedFiles}${state.more ? '+' : ''} uncommitted file${state.changedFiles === 1 ? '' : 's'}`, { why: 'changes', files: state.changedFiles, more: !!state.more })
        const head = await gitRevParse(holder.path, 'HEAD')
        const unpublished = head ? await gitUnpublishedCommits(cwd, head, branch, trunk, pushed) : null
        if (unpublished === null) throw kept('may hold commits no remote has (it could not be told)', { why: 'commits_unknown' })
        if (unpublished > 0) throw kept(`has ${unpublished} commit${unpublished === 1 ? '' : 's'} that no remote and not the trunk has`, { why: 'commits', count: unpublished })
      }
      // Restored between the read above and the mark: it is a session's worktree again, and is not taken
      if (this.host.meta.has(sid) || !this.host.store.trash.trashedSession(sid)) throw kept('was restored from the archive just now', { why: 'restored' })
      // A session working in it (a helper started there) loses its folder: refused, as deleting the worktree's session is
      const occupants = this.host.sessionsInside(archived.session)
      if (occupants.length) throw kept(`has ${sessionNames(occupants)} working in it`, { why: 'occupied', sessions: occupants.map((o) => o.name) })
      await gitWorktreeRemove(cwd, holder.path, { worktreeRoot: this.host.worktreeRoot })
    } finally {
      this.worktreeCleanup.delete(sid)
    }
    console.error(`[worktree] removed the archived session ${sid.slice(0, 8)}'s worktree at ${holder.path} to start a new one on ${branch}`)
  }

  /**
   * Removes the session folders in the worktree root that a worktree removal left part way (#2344): a folder named as
   * this host names one (`<project id>/<session id>`, the id a UUID) that no session owns, that git does not list and
   * that has no `.git` of its own, so no git command can reach or recover it. Owned means a live or archived session has
   * its name as its id, or has it (or a folder inside it) as its worktree or working folder.
   *
   * A folder no session owns that git still lists stays (`leftoverOnly`): a purge without "remove worktree" keeps it on
   * the person's word, and "no uncommitted changes and no unpublished commits" still misses what git ignores (`.env`,
   * local builds). Each removal and each folder kept for want of an owner is a line in the log.
   *
   * Run once as the host starts: the folders are listed before this returns its promise, so a worktree made by this
   * host is never among them; ownership is read again for each folder just before it is judged.
   */
  sweepLeftoverWorktrees(): Promise<void> {
    const root = this.host.worktreeRoot
    const projects = childFolders(root)
      .filter(isProjectId)
      .map((projectId) => ({ projectId, folders: childFolders(join(root, projectId)).filter(isUuid).map((name) => join(root, projectId, name)) }))
    return (async () => {
      for (const { projectId, folders } of projects) {
        const orphans = folders.filter((path) => !this.ownedFolder(path))
        if (!orphans.length) continue
        let repo: string
        try {
          repo = this.host.cwdOf(projectId)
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

  /**
   * Whether a live or archived session has `path`'s name as its id, or `path` or a folder inside it as its worktree or
   * working folder. Only a path written under the worktree root is resolved: one elsewhere cannot be inside, and resolving
   * it could wait on a drive that is not there.
   */
  private ownedFolder(path: string): boolean {
    const id = basename(path)
    if (this.host.meta.has(id) || this.host.store.trash.isTrashed(id)) return true
    const roots = [this.host.worktreeRoot, canonicalPath(this.host.worktreeRoot)]
    const real = canonicalPath(path)
    const sessions = [...this.host.meta.values(), ...this.host.store.sessions.readSessions('1 = 1')]
    return sessions.some((s) => {
      if (s.id === id) return true
      const used = [s.worktree?.path, this.host.store.sessions.sessionCwd(s.id)]
      return used.some((p) => p != null && roots.some((r) => isInside(r, p)) && isInside(real, canonicalPath(p)))
    })
  }

  /**
   * Takes away a worktree this host just checked out for a session that never came up (#774, #167): the folder and its
   * branch, which `-b` created in the same call, so it holds no commit. No snapshot is kept (#608): nothing but
   * Centralu's own setup wrote there (copies of project files, the setup command's output), and no agent ever ran in
   * it. Returns what was left, none when both went; never throws, as it runs on a failure already thrown.
   */
  async discardNewWorktree(cwd: string, worktree: Worktree, projectId: string, keepBranch = false): Promise<LeftBehind[]> {
    const left: LeftBehind[] = []
    await gitWorktreeRemove(cwd, worktree.path, { worktreeRoot: this.host.worktreeRoot }).catch((e: unknown) => left.push({ what: 'worktree', name: worktree.path, cause: errorMessage(e).trim() }))
    // A branch that was there before (#1662) is not this host's to take away; the worktree's folder is named by the session id
    if (keepBranch) this.host.store.settings.deleteAppSetting(branchWasThereKey(basename(worktree.path)))
    else await gitBranchDelete(cwd, worktree.branch, this.host.gitTrust(projectId)).catch((e: unknown) => left.push({ what: 'branch', name: worktree.branch, cause: errorMessage(e).trim() }))
    if (left.length) console.error(`[worktree] a worktree made for a session that never started was not removed: ${leftText(left)}`)
    return left
  }

  /** A worktree is created **outside the repository** — the person's repository is never touched with it (not
   * even .gitignore) */
  private worktreePathFor(projectId: string, sessionId: string): string {
    /*
     * The two ids are exactly the two path segments (#132) — if either is not a plain segment, this
     * path lands outside the root. Given `"../escaped"`, a worktree was once created outside the root,
     * and the check for whether it was a registered project happened only after that. The type
     * boundary (`ProjectId`) already filters this, but the code building the path checks it again
     * itself — this function is also called by callers that never go through RPC.
     */
    if (!isProjectId(projectId)) throw rpcError(`Not a project id: ${projectId}`)
    if (!isSessionId(sessionId)) throw rpcError(`Not a session id: ${sessionId}`)
    return join(this.host.worktreeRoot, projectId, sessionId)
  }

  /**
   * Sets up a new worktree's workspace (#69): copy configured files, install JS dependencies (#2610), run setup. A fresh worktree is an
   * empty workspace with only tracked files (no node_modules, no .env), so the session's first turn would start with "command
   * not found", and the agent cannot recover a .env-type file on its own (its contents were never in git). **Session creation
   * continues even if this fails:** a half-set-up workspace is something the agent can finish itself, but failing to create the
   * session because setup died would leave the person with nothing and no idea why. A failure is logged to stderr (-> host.log)
   * and returned, one line each, so the new session can say it (#841 item 3): logged only, a `.env` that never arrived was
   * found by the agent's first failing command. **All of it shares one deadline (`PROVISION_MS`)**, which may outlast the
   * 30-second RPC limit: a delayed creation response is better than a first turn competing with an install. The limits and
   * their measurements: docs/agent-host/delegation/child-workspace.md "A usable worktree".
   */
  private async provisionWorktree(projectCwd: string, worktree: Worktree, projectId: string): Promise<string[]> {
    const until = Date.now() + PROVISION_MS
    const setup = this.host.store.projects.worktreeSetup(projectId) ?? { copyFiles: [], command: '' }
    const problems: string[] = []
    const problem = (line: string) => {
      console.error(`[worktree] ${line}`)
      problems.push(line)
    }

    for (const f of setup.copyFiles) {
      /*
       * Blocks path escape — this list is only ever meant to hold paths relative to inside the
       * project. The old comment claimed "same rule as the fs port", but in practice it was a plain
       * string comparison (#95): a `.env` that was actually a symlink pointing outside still passed
       * because its text looked like it was inside the project, and `cp -Rc` copied the symlink as a
       * symlink, leaving a window straight to `~/.ssh` inside the worktree (measured). Now it really
       * does call the same function — walking each segment with lstat, resolving links, and checking
       * the result is inside the realpath'd root.
       *
       * What comes back is **the real path.** So a `.env` link that pointed inside the project arrives
       * in the worktree as an actual file — not a window back into the original repository. If
       * worktree isolation can be broken by a single symlink, this feature has no reason to exist.
       */
      let src: string
      try {
        src = await resolveExisting(projectCwd, f)
      } catch (err) {
        // A missing file is skipped, but leaves a trace — if .env silently never arrives, that is discovered
        // much too late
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
      /*
       * Session creation continues even if a single copy fails (#167) — this is the promise made in the header comment above.
       * It sits inside the try block: outside it, a single unreadable file inside node_modules would throw all the way out of
       * createSession, and since that path runs before the failure cleanup, the worktree and its branch would be left with no
       * owner.
       */
      try {
        // Clone is tried first (#76) — an 8.5GB target crosses over in 4 seconds and 10MB (measured). Falls
        // back to a plain copy if that fails
        await copyTree(src, dst, { links: { from: projectCwd, to: worktree.path } })
      } catch (err) {
        problem(`copy failed: ${f} — ${errorMessage(err)}`)
      }
      // Links inside the tree are checked only after the copy finishes — the line between what stays
      // and what gets removed lives in dropEscapingLinks.
      // Even if the copy stopped partway through, whatever links did cross over are still checked — a
      // half-finished tree can still have a window in it.
      // If nothing at all crossed over, there is nothing to check (any other kind of failure is still thrown)
      const landed = await dropEscapingLinks(worktree.path, dst, projectCwd).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return []
        throw err
      })
      for (const gone of landed) {
        problem(`link dropped (points outside the worktree): ${gone}`)
      }
    }

    // Install scripts by the same trust that decides what the project's sessions read (`settingFilesFor`)
    const deps = await prepareWorktreeDependencies(projectCwd, worktree.path, { trusted: this.host.projectTrusted(projectId), until }).catch((err: Error) => [
      `dependencies skipped (${worktree.branch}): ${err.message}`,
    ])
    for (const line of deps) problem(line)

    if (!setup.command) return problems
    const timeoutMs = Math.min(SETUP_TIMEOUT_MS, until - Date.now())
    if (timeoutMs <= 0) {
      problem(`setup command not run, as the worktree's setup had no time left: ${setup.command}`)
      return problems
    }
    /*
     * Two deterministic variables — this is the entire extent of what the app knows about resource
     * assignment (#69's resource decision). The index is this project's existing worktree session
     * count + 1. It can be reused after a deletion, but the consequence of a collision is an error
     * message, not a disaster — the kind of thing an agent can read and fix.
     */
    const index = [...this.host.meta.values()].filter((s) => s.projectId === projectId && s.worktree).length + 1
    // The shell and everything it started end together at the limit: a setup command is a person's own script
    const ran = await realOs().processes.runShell(setup.command, {
      cwd: worktree.path,
      timeoutMs,
      contained: false,
      env: { ...process.env, CENTRALU_WORKTREE: worktree.branch, CENTRALU_WORKTREE_INDEX: String(index) },
    })
    if (ran.code === 0 && !ran.ended) {
      console.error(`[worktree] setup ok (${worktree.branch}): ${setup.command}`)
    } else {
      // Continues even on failure — the reason is in the comment above
      const why = ran.ended ? `it did not finish within ${durationText(timeoutMs)}` : `exit ${String(ran.code ?? ran.signal)}`
      const stderr = ran.stderr.toString('utf8')
      console.error(`[worktree] setup failed (${worktree.branch}): ${why}\n${stderr.slice(0, 2000)}`)
      // The session's line carries the end of stderr, where a failing command says why
      const tail = stderr.trim().split('\n').slice(-3).join(' / ').slice(-300)
      problems.push(`setup command failed: ${setup.command} — ${why}${tail ? ` (${tail})` : ''}`)
    }
    return problems
  }

  /** Prevent a send/resume from racing the snapshot and worktree removal: the child, by id, and its worktree folder */
  readonly worktreeCleanup = new Map<string, string>()

  /**
   * Whether a cleanup under way holds this session still (#647): the child whose worktree goes, and every session whose
   * folder is inside that worktree. A helper the child started works there; woken during the snapshot, it would write
   * into a folder about to be removed. Cheap while no cleanup runs, which is nearly always.
   */
  worktreeCleanupBlocks(sessionId: string): boolean {
    if (this.worktreeCleanup.size === 0) return false
    if (this.worktreeCleanup.has(sessionId)) return true
    const cwd = this.host.store.sessions.sessionCwd(sessionId) ?? this.host.meta.get(sessionId)?.worktree?.path
    if (!cwd) return false
    const path = canonicalPath(cwd)
    for (const folder of this.worktreeCleanup.values()) if (isInside(folder, path)) return true
    return false
  }

  /** #608: the parent decides; local work follows the session into the session archive in every preset. */
  async cleanUpWorktreeChild(target: SessionInfo): Promise<{ ok: true; branch: string; setAside: { changedFiles: number; commits: number }; warning?: string; note?: string } | { ok: false; error: string }> {
    if (this.host.keptByStar(target.id)) throw new Starred()
    if (!target.worktree?.base || !target.projectId) {
      return { ok: false, error: `"${target.name}" works in no worktree of its own, so there is nothing to clean up — the person deletes a session` }
    }
    /*
     * Background work left after the turn (#718) is named, and it is what agent_session's stop stops. A timer the tool
     * holds (`/loop`, a scheduled prompt) is not work: stop cannot reach it, so it does not hold the cleanup either
     */
    const work = this.host.handles.has(target.id) ? workTasks(target.backgroundTasks) : []
    const running = this.host.agentRuns.has(target.id)
    if (running || !atRest({ ...target, backgroundTasks: work })) {
      if (!running && atRest({ ...target, backgroundTasks: [] })) {
        const names = (tasks: readonly BackgroundTask[]) => (tasks.length ? tasks.map((t) => frameField(t.description)).join(', ') : null)
        return {
          ok: false,
          error: this.host.sessionTexts.workRunning({
            name: target.name,
            sessionId: target.id,
            all: names(work) ?? '',
            stoppable: names(work.filter((t) => t.stoppable)),
            other: names(work.filter((t) => !t.stoppable)),
          }),
        }
      }
      return { ok: false, error: `"${target.name}" is still working — stop it or wait first` }
    }
    // A folder that is already gone holds no work to lose (#715): cleanup goes on without a snapshot
    const folder = worktreeFolderState(target.worktree.path)
    if (typeof folder === 'object') {
      return { ok: false, error: `Cannot reach the worktree folder for "${target.name}" (${target.worktree.path}): ${folder.unreachable}. Nothing was removed; try again once the folder can be read.` }
    }
    const folderGone = folder === 'gone'
    if (this.host.resuming.has(target.id) || this.host.restartPolicy.deferredRestarts.has(target.id)) return { ok: false, error: `"${target.name}" is waking or restarting — wait for it first` }
    if (this.worktreeCleanup.has(target.id)) return { ok: false, error: 'This worktree is already being removed' }
    // A sidebar delete already under way keeps the worktree in place; it is not taken away behind it (#647)
    if (this.host.trashing.has(target.id)) return { ok: false, error: `"${target.name}" is already being deleted; its worktree stays in place` }
    const occupied = (): { ok: false; error: string } | null => {
      const occupants = this.host.sessionsInside(target)
      if (!occupants.length) return null
      return { ok: false, error: `${sessionNames(occupants)} ${occupants.length === 1 ? 'is' : 'are'} still in the worktree of "${target.name}" — delete ${occupants.length === 1 ? 'it' : 'them'} first` }
    }
    const taken = occupied()
    if (taken) return taken
    const { branch, path } = target.worktree
    this.worktreeCleanup.set(target.id, canonicalPath(path))
    try {
      const cwd = this.host.cwdOf(target.projectId)
      // Disposal must succeed before reading a snapshot or removing any files. An idle CLI is still a process.
      const handle = this.host.handles.get(target.id)
      if (handle) {
        await handle.dispose()
        this.host.handles.delete(target.id)
        this.host.running.delete(target.id)
      }
      if (folderGone) return await this.cleanUpGoneWorktree(target, cwd, branch, path)
      const trunk = await gitRevParse(cwd, this.host.trunkOf(target.projectId) ?? 'HEAD')
      const setAside = await saveWorktreeRecovery(target.id, path, trunk ?? 'missing-trunk', branch)
      if (setAside.changedFiles || setAside.commits) {
        this.host.onEvent({ type: 'notice', sessionId: target.id, level: 'info', from: 'Centralu', label: 'worktree recovery',
          text: `Local work saved before worktree deletion: ${setAside.changedFiles} uncommitted files, ${setAside.commits} commits not on the trunk. Recovery patches and bundles are at ${worktreeRecoveryDir(target.id)}. Restore from Settings → Archive or recover these files manually before deleting this session for good.` })
      }
      // The snapshot took a while (bundles may take up to two minutes): a session may have come into the folder meanwhile
      // (one restored from the session archive, one opened there). It stays in place, and so does the worktree; the snapshot is kept.
      const appeared = occupied()
      if (appeared) return appeared
      await this.host.trashSession(target.id, false, false, setAside)
      const appearedSince = occupied()
      if (appearedSince) return { ok: true, branch, setAside, warning: `The session is in the session archive, but worktree ${path} and branch ${branch} were left: ${appearedSince.error}. Recovery files are at ${worktreeRecoveryDir(target.id)}.` }
      try {
        await gitWorktreeRemove(cwd, path, { unlocked: true, worktreeRoot: this.host.worktreeRoot })
      } catch (e) {
        return { ok: true, branch, setAside, warning: `The session is in the session archive, but worktree ${path} and branch ${branch} were left: ${errorMessage(e)}. Recovery files are at ${worktreeRecoveryDir(target.id)}.` }
      }
      if (this.branchWasThere(target.id, branch)) return { ok: true, branch, setAside, note: `Branch ${branch} was kept: it was there before this session started on it.` }
      try {
        await gitBranchDelete(cwd, branch, this.host.gitTrust(target.projectId))
        await clearRecoveredBranchMark(cwd, branch).catch(() => {})
      } catch (e) {
        return { ok: true, branch, setAside, warning: `The session is in the session archive and its worktree was removed, but branch ${branch} was left: ${errorMessage(e)}. Recovery files are at ${worktreeRecoveryDir(target.id)}.` }
      }
      return { ok: true, branch, setAside }
    } catch (e) {
      return { ok: false, error: `Could not finish removing "${branch}": ${errorMessage(e)}. Any saved recovery files are at ${worktreeRecoveryDir(target.id)}.` }
    } finally {
      this.worktreeCleanup.delete(target.id)
    }
  }

  /**
   * agent_session delete of a child a hub started here with a worktree (#1161 item 3, `agents.deleteAgentChild`): the
   * session goes to the session archive, and the worktree made for it goes too when nothing would be lost by it. Only that one:
   * a worktree Centralu made (`base`) on the branch the hub asked for, for a session another session started (its
   * recorded agent depth), so never the project's own folder or a worktree session of the person's. Only when nothing
   * is lost: nothing uncommitted, and every commit of its own on a remote or the trunk (`gitUnpublishedCommits`). Otherwise, or when the cleanup refuses (work still running there,
   * another session in its folder), the session still goes to the session archive, the worktree stays, and the answer says why.
   *
   * The hub stops a running turn before it asks: a turn just stopped is waited out for a few seconds
   * (`STOPPING_WAIT_MS`), since the cleanup refuses a session still in its turn.
   */
  async deleteHubChild(
    sessionId: string,
    branch: string,
  ): Promise<{ worktree: 'removed' | 'kept' | 'none'; path?: string; branch?: string; why?: string; note?: string }> {
    // A delete that came twice (a retry after a lost answer, two at once) finds it gone: deleted, as `agents.deleteSession` says too
    const already = { worktree: 'none' as const, note: 'it had been deleted there already' }
    let m = this.host.meta.get(sessionId)
    if (!m) return already
    const wt = m.worktree
    if (!wt) {
      await this.host.trashSession(sessionId)
      return { worktree: 'none' }
    }
    const kept = async (why: string) => {
      // Another delete is removing this worktree now: that one takes the session too, and says what it did
      if (!this.worktreeCleanup.has(sessionId)) await this.host.trashSession(sessionId)
      return { worktree: 'kept' as const, path: wt.path, branch: wt.branch, why }
    }
    const projectId = m.projectId
    /*
     * Only the worktree Centralu made for a session another session started (#1161): a person's own worktree
     * session on the same branch name, named by an id a caller knows, is never one, whatever else holds
     */
    if (!wt.base || wt.branch !== branch || !projectId || (!m.askedBy && !m.startedFromHub)) {
      return kept(`it is not the worktree Centralu made for an agent started on ${branch}`)
    }
    for (const until = Date.now() + STOPPING_WAIT_MS; inTurn(m.state) && Date.now() < until; ) {
      await sleep(100)
      m = this.host.meta.get(sessionId)
      if (!m) return already
    }
    const folder = worktreeFolderState(wt.path)
    if (typeof folder === 'object') return kept(`its folder cannot be read (${folder.unreachable})`)
    if (folder === 'present') {
      const state = await gitWorktreeDirty(wt.path, this.host.gitTrust(projectId))
      if (state.unknown) return kept('whether it holds uncommitted changes could not be told')
      if (state.dirty) return kept(`it holds ${state.changedFiles}${state.more ? '+' : ''} uncommitted file${state.changedFiles === 1 ? '' : 's'}`)
      const cwd = this.host.cwdOf(projectId)
      const head = await gitRevParse(wt.path, 'HEAD')
      const unpublished = head ? await gitUnpublishedCommits(cwd, head, wt.branch, this.host.trunkOf(projectId) ?? 'HEAD') : null
      if (unpublished === null) return kept('whether its commits are pushed could not be told')
      if (unpublished > 0) return kept(`it has ${unpublished} commit${unpublished === 1 ? '' : 's'} that no remote and not the trunk has: push ${wt.branch}, then delete it there`)
    }
    const r = await this.cleanUpWorktreeChild(m)
    // Refused before anything was touched: the session goes as a plain delete would take it, the worktree stays
    if (!r.ok) return this.host.meta.has(sessionId) ? kept(withoutStop(r.error)) : { worktree: 'kept', path: wt.path, branch: wt.branch, why: withoutStop(r.error) }
    /*
     * Trashed, but the worktree or its branch stayed behind (`warning`), or the folder was already gone and the branch
     * kept or removed by what it holds (`note`, #715): the cleanup's own words are the answer, not "nothing was lost"
     */
    const said = r.warning ?? r.note
    if (said) return { worktree: r.warning ? 'kept' : 'removed', path: wt.path, branch: wt.branch, note: withoutStop(said) }
    return { worktree: 'removed', path: wt.path, branch: wt.branch }
  }

  /**
   * Cleanup of a child whose worktree folder is already gone (#715): `gh pr merge --delete-branch` run beside it, or a
   * person, removed it. Nothing is left to save. The session goes to the session archive, git's stale entry is pruned, and the
   * branch stays when it holds commits the trunk lacks (or when that cannot be told), so no work is lost with it.
   * Runs inside cleanUpWorktreeChild, which holds the cleanup mark.
   */
  private async cleanUpGoneWorktree(
    target: SessionInfo,
    cwd: string,
    branch: string,
    path: string,
  ): Promise<{ ok: true; branch: string; setAside: { changedFiles: number; commits: number }; note: string }> {
    const setAside = { changedFiles: 0, commits: 0 }
    const gone = `The worktree folder was already gone (${path})`
    await this.host.trashSession(target.id, false, false, undefined, true)
    const key = canonicalKey(path)
    const listedNow = async () => (await gitWorktreeList(cwd)).some((w) => canonicalKey(w.path) === key)
    const had = await listedNow().catch(() => false)
    let entry: string
    try {
      await gitWorktreePrune(cwd)
      // Said only when git no longer lists it afterwards (a locked entry stays)
      entry = !had ? "git had no entry for it" : (await listedNow().catch(() => true)) ? "git's entry for it is still listed" : "git's entry was pruned"
    } catch (e) {
      return { ok: true, branch, setAside, note: `${gone}, but git's entry for it could not be pruned (${errorMessage(e)}); branch ${branch} was left.` }
    }
    const head = `${gone}; the session is in the session archive and ${entry}.`
    if ((await gitRevParse(cwd, `refs/heads/${branch}`)) === null) {
      return { ok: true, branch, setAside, note: `${head} Branch ${branch} was already gone.` }
    }
    const elsewhere = (await gitWorktreeList(cwd).catch(() => [])).find((w) => w.branch === branch)
    if (elsewhere) {
      return { ok: true, branch, setAside, note: `${head} Branch ${branch} was kept: it is checked out at ${elsewhere.path}.` }
    }
    if (this.branchWasThere(target.id, branch)) return { ok: true, branch, setAside, note: `${head} Branch ${branch} was kept: it was there before this session started on it.` }
    const ahead = await gitBranchAhead(cwd, branch, this.host.trunkOf(target.projectId!) ?? 'HEAD')
    if (ahead === null || ahead > 0) {
      return { ok: true, branch, setAside, note: `${head} Branch ${branch} was kept${ahead ? ` because it has ${ahead} commit${ahead === 1 ? '' : 's'} the trunk lacks` : ''}.` }
    }
    try {
      await gitBranchDelete(cwd, branch, this.host.gitTrust(target.projectId!))
      await clearRecoveredBranchMark(cwd, branch).catch(() => {})
    } catch (e) {
      return { ok: true, branch, setAside, note: `${head} Branch ${branch} was left: ${errorMessage(e)}.` }
    }
    return { ok: true, branch, setAside, note: `${head} The merged branch ${branch} was removed.` }
  }
}
