import { GIT_WRITE_TIMEOUT_MS } from '@cc/protocol'
import { execFailure } from './exec-error.js'
import { gitIn, isGitCancelled, runGit, type GitAt } from './git-exec.js'
import { assertCanonicalGitPath, gitBranches, gitRevParse, gitStatusFiles, isRepo, literalPathspec } from './git.js'

function gitWrite(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  return runGit(cwd, args, { allowRepoPrograms: true, timeout: GIT_WRITE_TIMEOUT_MS, signal })
}

export type GitWriteResult = { ok: boolean; message?: string; cancelled?: true }

export async function gitCheckout(
  at: GitAt,
  branch: string,
  opts: { dryRun?: boolean; signal?: AbortSignal } = {},
): Promise<GitWriteResult & { conflicts: string[] }> {
  const cwd = gitIn(at).cwd
  if (!(await isRepo(cwd))) return { ok: false, conflicts: [], message: 'Not a git repository' }
  if (opts.dryRun) {
    const dirty = (await gitStatusFiles(at)).filter((f) => f.status !== '?').map((f) => f.path)
    return { ok: dirty.length === 0, conflicts: [...new Set(dirty)] }
  }
  try {
    const local = await gitRevParse(cwd, `refs/heads/${branch}`)
    const remote = !local && (await gitRevParse(cwd, `refs/remotes/${branch}`))
    await gitWrite(cwd, ['switch', ...(remote ? ['--track'] : []), '--end-of-options', branch], opts.signal)
    return { ok: true, conflicts: [] }
  } catch (e) {
    return { ...failed(e), conflicts: [] }
  }
}

export async function gitStage(cwd: string, paths: string[], unstage = false, signal?: AbortSignal): Promise<void> {
  if (paths.length === 0) return
  const safePaths = await Promise.all(paths.map((path) => assertCanonicalGitPath(cwd, path)))
  const pathspecs = safePaths.map(literalPathspec)
  await gitWrite(cwd, unstage ? ['restore', '--staged', '--', ...pathspecs] : ['add', '--', ...pathspecs], signal)
}

export async function gitCommit(cwd: string, message: string, signal?: AbortSignal): Promise<GitWriteResult> {
  try {
    await gitWrite(cwd, ['commit', '-m', message], signal)
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}

export async function gitPush(cwd: string, signal?: AbortSignal): Promise<GitWriteResult> {
  try {
    const branches = await gitBranches(cwd)
    const current = branches.find((b) => b.current)
    if (!current) return { ok: false, message: 'Current branch is unknown (detached HEAD)' }
    const args = current.upstream ? ['push'] : ['push', '--set-upstream', 'origin', `refs/heads/${current.name}`]
    await gitWrite(cwd, args, signal)
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}

function failed(e: unknown): GitWriteResult {
  return isGitCancelled(e) ? { ok: false, message: 'Cancelled', cancelled: true } : { ok: false, message: cleanGitError(e) }
}

function cleanGitError(e: unknown): string {
  const err = execFailure(e)
  const text = err.stderr?.trim() || err.stdout?.trim() || err.message || 'Unknown error'
  return text.trim().split('\n').slice(0, 6).join('\n')
}

export class GitWriteRuns {
  private readonly running = new Map<string, Set<AbortController>>()

  async run<T>(key: string, write: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    const set = this.running.get(key) ?? new Set<AbortController>()
    this.running.set(key, set)
    set.add(controller)
    try {
      return await write(controller.signal)
    } finally {
      set.delete(controller)
      if (set.size === 0 && this.running.get(key) === set) this.running.delete(key)
    }
  }

  cancel(key: string): boolean {
    const set = this.running.get(key)
    if (!set || set.size === 0) return false
    for (const controller of set) controller.abort()
    return true
  }
}
