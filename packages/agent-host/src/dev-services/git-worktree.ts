import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { rpcError } from '../kernel/rpc-error.js'
import { execFailure } from './exec-error.js'
import { GIT_WRITE_TIMEOUT_MS } from '@cc/protocol'
import { cloneEnv, gitIn, type GitIn } from './git-exec.js'
import { git, gitHeadSha, gitIgnoredPaths, gitRevParse, gitSummary, isRepo, type GitAt, type SummaryLimits } from './git.js'
import { removeData } from './data-folder.js'
import { canonicalKey, canonicalPath, canonicalPathLater } from './path-guard.js'
import { realOs } from '../os/real.js'


export type Worktree = { path: string; branch: string; base?: string }

export async function gitWorktreeAdd(
  repo: GitIn,
  path: string,
  branch: string,
  from?: string,
  existing = false,
): Promise<Worktree> {
  if (!repo.trusted) {
    throw rpcError('A worktree can only be created in a trusted project')
  }
  await repo.run(existing ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, ...(from ? [from] : [])], { timeout: GIT_WRITE_TIMEOUT_MS })
  return { path, branch }
}

export const FORK_FETCH_TIMEOUT_MS = 20_000

export type ForkFact =
  | { how: 'fetched'; there: string; sha: string; onlyLocal?: { branch: string; n: number }; moved?: { branch: string; was: string } }
  | { how: 'noTrunk'; sha: string }
  | { how: 'fromHead'; why: string | null; branch: string; sha: string }
  | { how: 'fromLocal'; why: string | null; ref: string; sha: string; behind?: { there: string; n: number } }
  | { how: 'noCommit' }

export type ForkFound = {
  sha: string | null; ref: string; fact: ForkFact
  unfetched?: true
}

const NO_COMMIT: ForkFound = { sha: null, ref: 'HEAD', fact: { how: 'noCommit' } }


export const UNTRUSTED_NO_FETCH = "the project is not trusted, and a fetch runs the repository's network settings"

async function commitCount(cwd: string, range: string): Promise<number | null> {
  const n = Number((await git(cwd, ['rev-list', '--count', range]).catch(() => '')).trim())
  return Number.isFinite(n) && n >= 0 ? n : null
}

async function configValue(cwd: string, key: string): Promise<string> {
  return (await git(cwd, ['config', '--get', key]).catch(() => '')).trim()
}

export async function resolveForkBase(
  repo: GitIn,
  trunk: string | null,
  opts: { timeoutMs?: number } = {},
): Promise<ForkFound> {
  const repoCwd = repo.cwd
  const remotes = (await git(repoCwd, ['remote']).catch(() => '')).split('\n').map((r) => r.trim()).filter(Boolean)
  const local = async (name: string) => (await gitRevParse(repoCwd, `refs/heads/${name}`)) ? name : null
  let branch: string | null = null
  let remote: string | null = null
  if (trunk) {
    const prefixed = remotes.find((r) => trunk.startsWith(`${r}/`))
    if (!(await local(trunk)) && prefixed) {
      remote = prefixed
      branch = trunk.slice(prefixed.length + 1)
    } else {
      branch = trunk
    }
  } else {
    const head = (await git(repoCwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim()
    if (head.startsWith('origin/') && remotes.includes('origin')) {
      remote = 'origin'
      branch = head.slice('origin/'.length)
    } else {
      branch = (await local('main')) ?? (await local('master'))
    }
  }
  if (!branch) {
    const sha = await gitHeadSha(repoCwd)
    if (!sha) return NO_COMMIT
    return { sha, ref: 'HEAD', fact: { how: 'noTrunk', sha } }
  }
  if (!remote) remote = await gitBranchRemote(repoCwd, branch, remotes)
  const tracking = remote ? `refs/remotes/${remote}/${branch}` : null
  let why: string | null
  if (!remote || !tracking) {
    why = null
  } else if (!repo.trusted) {
    why = `Not fetched: ${UNTRUSTED_NO_FETCH}`
  } else {
    const fetched = await gitFetchBranch(repo, remote, branch, opts.timeoutMs)
    if ('why' in fetched) why = fetched.why
    else {
      const onlyLocal = (await local(branch)) ? await commitCount(repoCwd, `${tracking}..refs/heads/${branch}`) : null
      return {
        sha: fetched.sha,
        ref: `${remote}/${branch}`,
        fact: { how: 'fetched', there: `${remote}/${branch}`, sha: fetched.sha, ...(onlyLocal ? { onlyLocal: { branch, n: onlyLocal } } : {}) },
      }
    }
  }
  const l = await gitRevParse(repoCwd, `refs/heads/${branch}`)
  const trackingName = remote ? `${remote}/${branch}` : null
  const t = tracking ? await gitRevParse(repoCwd, tracking) : null
  let ref: string | null = null
  let sha: string | null = null
  if (l && t) {
    const trackingIsNewer = await git(repoCwd, ['merge-base', '--is-ancestor', l, t]).then(() => true, () => false)
    ;[ref, sha] = trackingIsNewer ? [trackingName, t] : [branch, l]
  } else if (l) [ref, sha] = [branch, l]
  else if (t) [ref, sha] = [trackingName, t]
  if (!ref || !sha) {
    const head = await gitHeadSha(repoCwd)
    if (!head) return NO_COMMIT
    return { sha: head, ref: 'HEAD', fact: { how: 'fromHead', why, branch, sha: head }, ...(remote ? { unfetched: true } : {}) }
  }
  const behindRemote = l && t && sha === l ? await commitCount(repoCwd, `refs/heads/${branch}..${tracking}`) : null
  const behind = behindRemote ? { behind: { there: `${remote}/${branch}`, n: behindRemote } } : {}
  return { sha, ref, fact: { how: 'fromLocal', why, ref, sha, ...behind }, ...(remote ? { unfetched: true } : {}) }
}

export async function gitBranchRemote(repoCwd: string, branch: string, remotes?: string[]): Promise<string | null> {
  const all = remotes ?? (await git(repoCwd, ['remote']).catch(() => '')).split('\n').map((r) => r.trim()).filter(Boolean)
  const own = await configValue(repoCwd, `branch.${branch}.remote`)
  return all.includes(own) ? own : all.includes('origin') ? 'origin' : all.length === 1 ? (all[0] ?? null) : null
}

export function gitFetchBranch(repo: GitIn, remote: string, branch: string, timeoutMs = FORK_FETCH_TIMEOUT_MS): Promise<{ sha: string } | { why: string }> {
  if (!repo.trusted) return Promise.resolve({ why: UNTRUSTED_NO_FETCH })
  const flight = `${canonicalKey(repo.cwd)}\n${remote}\n${branch}`
  const running = fetchesInFlight.get(flight)
  if (running) return running
  const fetch = fetchBranch(repo, remote, branch, timeoutMs).finally(() => fetchesInFlight.delete(flight))
  fetchesInFlight.set(flight, fetch)
  return fetch
}
const fetchesInFlight = new Map<string, Promise<{ sha: string } | { why: string }>>()

const LOCAL_FETCH_FAILURE = /cannot lock ref|unable to write|unable to create|unpack-objects|index-pack|permission denied.*\.git|no space left/i

async function fetchBranch(repo: GitIn, remote: string, branch: string, timeoutMs: number): Promise<{ sha: string } | { why: string }> {
  const repoCwd = repo.cwd
  const tracking = `refs/remotes/${remote}/${branch}`
  const key = `${canonicalKey(repoCwd)}\n${remote}`
  const failed = failedFetches.get(key)
  if (failed && Date.now() - failed.at < FETCH_RETRY_AFTER_MS) return { why: failed.why }
  try {
    const own = (await configValue(repoCwd, 'core.sshCommand')) !== ''
    await repo.run(['fetch', '--no-tags', '--no-recurse-submodules', '--quiet', '--', remote, `+refs/heads/${branch}:${tracking}`], {
      timeout: timeoutMs,
      env: cloneEnv(process.env, own),
    })
    failedFetches.delete(key)
    const sha = await gitRevParse(repoCwd, tracking)
    return sha ? { sha } : { why: `${remote} has no branch ${branch}` }
  } catch (e) {
    const f = execFailure(e)
    const said = f.stderr?.trim() || f.message || 'git failed'
    const why = `Could not fetch ${remote} (${said.split('\n')[0]})`
    if (!/couldn't find remote ref/i.test(said) && !LOCAL_FETCH_FAILURE.test(said)) failedFetches.set(key, { at: Date.now(), why })
    return { why }
  }
}

export const FETCH_RETRY_AFTER_MS = 5 * 60_000
const failedFetches = new Map<string, { at: number; why: string }>()

export async function gitRemoteTips(repoCwd: string, remote: string, branch: string): Promise<string[]> {
  const out = await git(repoCwd, ['log', '--walk-reflogs', '-n', '200', '--format=%H', `refs/remotes/${remote}/${branch}`]).catch(() => '')
  return out.split('\n').map((line) => line.trim()).filter(Boolean)
}

export async function gitBranchMerged(
  projectCwd: string,
  branch: string,
  baseSha: string,
  trunk = 'HEAD',
): Promise<boolean> {
  try {
    const tip = (await git(projectCwd, ['rev-parse', '--verify', `refs/heads/${branch}`])).trim()
    if (!tip || tip === baseSha) return false
    await git(projectCwd, ['merge-base', '--is-ancestor', tip, trunk])
    return true
  } catch {
    return false
  }
}

export async function gitValidBranchName(name: string): Promise<boolean> {
  try {
    await git(process.cwd(), ['check-ref-format', '--branch', name])
    return true
  } catch {
    return false
  }
}

type Removable = { unlocked?: boolean; worktreeRoot?: string; leftoverOnly?: boolean }

export async function worktreeToRemove(repoCwd: string, path: string, { unlocked = false, worktreeRoot, leftoverOnly = false }: Removable = {}): Promise<WorktreeEntry | undefined> {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${path} is a link, not a worktree; nothing was removed`)
  const { paths } = realOs()
  const list = await Promise.all((await gitWorktreeList(repoCwd)).map(async (w) => ({ ...w, real: await canonicalPathLater(w.path) })))
  const real = await canonicalPathLater(path)
  const root = worktreeRoot === undefined ? null : await canonicalPathLater(worktreeRoot)
  const entry = list.find((w) => paths.key(w.real) === paths.key(real))
  if (entry?.main) throw new Error(`${path} is a repository of its own, not a worktree`)
  if (entry && leftoverOnly) throw new Error(`git still lists ${path} as a worktree of ${repoCwd}; nothing was removed (git worktree remove takes it if it is not wanted)`)
  if (entry?.locked && !unlocked) throw new Error(`${path} is a locked worktree; unlock it first`)
  const below = (top: string, p: string) => paths.key(top) !== paths.key(p) && paths.inside(top, p)
  const held = list.find((w) => w !== entry && below(real, w.real))
  if (held) throw new Error(`${path} holds ${held.path}, which git lists as a checkout`)
  const leftover = root !== null && below(root, real) && relative(root, real).split(sep).length === 2
  if (!entry && (list.length === 0 || !leftover || existsSync(join(path, '.git')) || list.some((w) => below(w.real, real)))) {
    throw new Error(`${path} is not a worktree of ${repoCwd}`)
  }
  return entry
}

export async function gitWorktreeRemove(
  repoCwd: string,
  path: string,
  { resumable = false, recheck, remove, ...removable }: Removable & { resumable?: boolean; recheck?: () => Promise<unknown>; remove?: () => Promise<void> } = {},
): Promise<void> {
  const entry = await worktreeToRemove(repoCwd, path, removable)
  if (remove) await remove()
  else {
    await (resumable ? removeWhileGitCanTell(path, recheck) : removeData(path)).catch((e: Error) => {
      throw new Error(`${path} was removed only in part, and what is left stays there: ${e.message}`)
    })
  }
  if (entry) await git(repoCwd, ['worktree', 'remove', '--force', '--force', entry.path])
}

async function removeWhileGitCanTell(path: string, recheck?: () => Promise<unknown>): Promise<void> {
  const removeInside = async (names: string[]) => {
    for (const target of names.map((name) => resolve(path, name))) {
      if (realOs().paths.inside(canonicalPath(path), canonicalPath(dirname(target)))) await removeData(target)
    }
  }
  await removeInside(await gitIgnoredPaths(path).catch(() => []))
  await recheck?.()
  await removeInside(existsSync(path) ? (await realOs().files.promises.readdir(path)).filter((n) => n !== '.git') : [])
  await removeData(path)
}

export async function gitUnpublishedCommits(repoCwd: string, head: string, branch: string, trunk: string, pushed: string[] = []): Promise<number | null> {
  try {
    const n = Number((await git(repoCwd, ['rev-list', '--count', head, `refs/heads/${branch}`, '--not', trunk, '--remotes', ...pushed])).trim())
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

export async function gitCommitsOnlyHere(checkout: string, clone: boolean): Promise<number | null> {
  const n = (await git(checkout, ['rev-list', '--count', ...(clone ? ['--all', '--not', '--remotes'] : ['HEAD', '--not', '--branches', '--tags', '--remotes'])]).catch(() => '')).trim()
  return n ? Number(n) : null
}

export async function gitBranchDelete(repo: GitAt, branch: string): Promise<void> {
  await git(repo, ['branch', '-D', branch])
}

export async function gitWorktreeDirty(
  at: GitAt,
  limits: SummaryLimits = {},
): Promise<{ dirty: boolean; changedFiles: number; more?: true; unknown?: true }> {
  const { cwd: path, trusted } = gitIn(at)
  const summary = await gitSummary(at, limits)
  if (summary.unknown || summary.denied) return { dirty: true, changedFiles: 0, unknown: true }
  let changedFiles = summary.changedFiles
  if (!trusted && summary.isRepo) {
    const staged = await git(path, ['ls-files', '--stage', '-z']).catch(() => '')
    changedFiles += staged.split('\0').filter((line) => line.startsWith('160000 ')).length
  }
  return { dirty: changedFiles > 0, changedFiles, ...(summary.more ? { more: true as const } : {}) }
}

export const UNPUBLISHED_UNKNOWN = 'may hold commits no remote has (it could not be told)'

export type WorktreeEntry = { path: string; branch: string | null; main: boolean; locked: boolean }

export async function gitWorktreeList(repoCwd: string): Promise<WorktreeEntry[]> {
  if (!(await isRepo(repoCwd))) return []
  const out = await git(repoCwd, ['worktree', 'list', '--porcelain'])
  return out.split('\n\n').filter((block) => block.startsWith('worktree ')).map((block, i) => {
    const lines = block.split('\n').map((line) => line.trim())
    const branch = lines.find((line) => line.startsWith('branch refs/heads/'))
    return {
      path: (lines[0] ?? '').slice('worktree '.length),
      branch: branch ? branch.slice('branch refs/heads/'.length) : null,
      main: i === 0,
      locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
    }
  })
}

export async function gitOwnerOf(worktree: string): Promise<string | null> {
  if (!existsSync(join(worktree, '.git'))) return null
  return (await gitWorktreeList(worktree).catch(() => []))[0]?.path ?? null
}

export function gitLinkOf(worktree: string): 'none' | 'broken' | 'there' {
  const at = join(worktree, '.git')
  if (!existsSync(at)) return 'none'
  const repository = lstatSync(at).isFile() ? /^gitdir: (.+)$/m.exec(readFileSync(at, 'utf8'))?.[1] : undefined
  return repository && !existsSync(resolve(worktree, repository.trim())) ? 'broken' : 'there'
}
