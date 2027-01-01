import { execFailure } from './exec-error.js'
import { isAbsolute, relative, resolve } from 'node:path'
import { assertExistingPath, isMissingPathError } from './path-guard.js'
import { realOs } from '../os/real.js'
import type { GitBranch, GitCommit, GitFileStatus } from '@cc/protocol'
import type { GitIn } from './git-exec.js'
import { duSizes, walkedSizes } from './entry-sizes.js'
import { traitsFor } from '../os.js'
import { rpcError } from '../kernel/rpc-error.js'

export type GitSummary = {
  isRepo: boolean
  branch: string
  changedFiles: number
  denied?: boolean
  more?: true
  unknown?: true
}
export type { GitBranch, GitCommit, GitFileStatus, GitIn }

export async function isRepo(at: GitIn): Promise<boolean> {
  try {
    await at.run(['rev-parse', '--git-dir'])
    return true
  } catch (e) {
    if (notARepository(e)) return false
    throw e
  }
}

function notARepository(e: unknown): boolean {
  const err = execFailure(e)
  return /not a git repository|gitfile does not point to a valid repository/i.test(String(err.stderr || err.message || '')) || err.code === 'ENOENT'
}

const SUMMARY_CAP = 10_000

export type SummaryLimits = { cap?: number; timeoutMs?: number }

export async function gitSummary(at: GitIn, limits: SummaryLimits = {}): Promise<GitSummary> {
  const cap = limits.cap ?? SUMMARY_CAP
  let branch = '(detached)'
  const paths = new Set<string>()
  let more = false
  let skipNext = false
  const take = (entry: string) => {
    if (skipNext) {
      skipNext = false
      return
    }
    if (entry.startsWith('# branch.head ')) branch = entry.slice('# branch.head '.length).trim()
    if (!entry || entry.startsWith('#')) return
    const kind = entry[0]
    const fields = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : 1
    if (kind === '2') skipNext = true
    if (paths.size < cap) paths.add(entry.split(' ').slice(fields).join(' '))
    else if (!paths.has(entry.split(' ').slice(fields).join(' '))) more = true
  }
  try {
    await at.stream(
      ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
      (entry) => {
        take(entry.toString('utf8'))
        return more
      },
      { timeout: limits.timeoutMs },
    )
    return { isRepo: true, branch, changedFiles: paths.size, ...(more ? { more: true as const } : {}) }
  } catch (e) {
    const err = execFailure(e)
    const msg = String(err.stderr || err.message || '')
    if (/Operation not permitted|EPERM|EACCES|permission denied/i.test(msg)) return { isRepo: true, branch: '', changedFiles: 0, denied: true }
    if (notARepository(e)) return { isRepo: false, branch: '', changedFiles: 0 }
    return { isRepo: true, branch: '', changedFiles: 0, unknown: true }
  }
}

export async function gitStatusFiles(at: GitIn): Promise<GitFileStatus[]> {
  if (!(await isRepo(at))) return []
  const stdout = await at.run(['status', '--porcelain=v2', '-z', '--untracked-files=all'])
  const out: GitFileStatus[] = []

  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i] ?? ''
    if (!entry) continue
    if (entry.startsWith('1 ') || entry.startsWith('2 ')) {
      const parts = entry.split(' ')
      const xy = parts[1] ?? '..'
      const rename = entry.startsWith('2 ')
      const path = parts.slice(rename ? 9 : 8).join(' ')
      if (rename) i++
      if (!path) continue
      const [x, y] = [xy[0] ?? '.', xy[1] ?? '.']
      if (x !== '.') out.push({ path, staged: true, status: mapStatus(x) })
      if (y !== '.') out.push({ path, staged: false, status: mapStatus(y) })
    } else if (entry.startsWith('? ')) {
      out.push({ path: entry.slice(2), staged: false, status: '?' })
    } else if (entry.startsWith('u ')) {
      const path = entry.split(' ').slice(10).join(' ')
      if (path) out.push({ path, staged: false, status: 'U' })
    }
  }
  return out
}

function mapStatus(c: string): GitFileStatus['status'] {
  if (c === 'A') return 'A'
  if (c === 'D') return 'D'
  if (c === 'R' || c === 'C') return 'R'
  if (c === 'U') return 'U'
  return 'M'
}

function assertLexicalGitPath(cwd: string, path: string): string {
  if (!path || path.includes('\0') || path.startsWith(':')) {
    throw rpcError('Invalid git path')
  }
  const root = resolve(cwd)
  const target = isAbsolute(path) ? resolve(path) : resolve(root, path)
  const rel = relative(root, target)
  if (rel === '') throw rpcError('Path is the project root, not a file in it')
  if (realOs().paths.inside(root, target)) return rel
  throw rpcError('Path is outside the project')
}

export async function assertCanonicalGitPath(cwd: string, path: string): Promise<string> {
  const rel = assertLexicalGitPath(cwd, path)
  try {
    await assertExistingPath(cwd, path)
  } catch (error) {
    if (isMissingPathError(error)) return rel
    throw error
  }
  return rel
}

export function literalPathspec(path: string): string {
  return `:(literal)${path}`
}

export const GIT_DIFF_MAX_CHARS = 400_000

export async function gitDiff(
  at: GitIn,
  path: string,
  opts: { staged?: boolean; maxChars?: number } = {},
): Promise<{ diff: string; truncated: boolean; binary: boolean }> {
  const { cwd } = at
  if (!(await isRepo(at))) return { diff: '', truncated: false, binary: false }
  const safePath = await assertCanonicalGitPath(cwd, path)
  const args = ['diff', '--no-color', '--no-ext-diff']
  if (opts.staged) args.push('--cached')
  args.push('--', literalPathspec(safePath))

  let stdout: string
  try {
    stdout = await at.run(args)
  } catch {
    return { diff: '', truncated: false, binary: false }
  }
  if (!stdout.trim() && !opts.staged) {
    try {
      stdout = await at.run(['diff', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', safePath])
    } catch (e) {
      stdout = execFailure(e).stdout ?? ''
    }
  }

  const binary = /^Binary files /m.test(stdout) || stdout.includes('\0')
  const max = opts.maxChars ?? GIT_DIFF_MAX_CHARS
  const truncated = stdout.length > max
  return { diff: binary ? '' : truncated ? stdout.slice(0, max) : stdout, truncated, binary }
}

export async function gitLogPath(at: GitIn, rel = '', limit = 20): Promise<{ repo: boolean; commits: GitCommit[] }> {
  const { cwd } = at
  if (!(await isRepo(at))) return { repo: false, commits: [] }
  const SEP = '\x1f'
  let path: string[]
  try {
    path = rel === '' ? [] : ['--', assertLexicalGitPath(cwd, rel)]
  } catch {
    return { repo: true, commits: [] }
  }
  let stdout: string
  try {
    stdout = await at.run(['log', '--no-show-signature', '--topo-order', `-n${limit}`, `--pretty=format:%H${SEP}%h${SEP}%s${SEP}%an${SEP}%at${SEP}%P`, ...path])
  } catch (e) {
    if ((await gitRevParse(at, 'HEAD')) === null) return { repo: true, commits: [] }
    throw e
  }
  return {
    repo: true,
    commits: stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha = '', shortSha = '', subject = '', author = '', when = '0', parents = ''] = line.split(SEP)
        return { sha, shortSha, subject, author, when: Number(when) * 1000, parents: parents.split(' ').filter(Boolean) }
      }),
  }
}

export const gitLogFolder = (at: GitIn, folder: string, limit = 20) => gitLogPath(at, relative(at.cwd, folder), limit)

export async function gitLog(at: GitIn, limit = 50): Promise<GitCommit[]> {
  return (await gitLogPath(at, '', limit)).commits
}

export async function gitCommitDetail(at: GitIn, sha: string): Promise<{ files: string[]; diff: string; truncated: boolean }> {
  if (!(await isRepo(at))) return { files: [], diff: '', truncated: false }
  const show = ['show', '--diff-merges=first-parent', '--pretty=format:']
  const files = (await at.run([...show, '--name-only', '--end-of-options', sha])).split('\n').filter(Boolean)
  const raw = await at.run([...show, '--no-color', '--end-of-options', sha])
  const max = GIT_DIFF_MAX_CHARS
  return { files, diff: raw.slice(0, max), truncated: raw.length > max }
}

export async function gitOriginUrl(at: GitIn): Promise<string | null> {
  try {
    return (await at.run(['config', '--get', 'remote.origin.url'])).trim() || null
  } catch {
    return null
  }
}

export async function gitCommitsSince(at: GitIn, since: number, named: readonly string[]): Promise<string[]> {
  const made = await at.run(['rev-list', '--no-walk', '--ignore-missing', `--since=@${Math.floor(since / 1000)}`, '--stdin'], { input: named.join('\n'), env: { GIT_NO_LAZY_FETCH: '1' } })
  return made.split('\n').filter(Boolean)
}

export async function gitAnswer(at: GitIn, question: string[]): Promise<string | null> {
  try {
    return (await at.run(question)).trim()
  } catch (e) {
    const { code, stderr = '' } = execFailure(e)
    if (code === 1 && !stderr.includes('ignoring broken ref')) return null
    throw e
  }
}

export async function gitRevParse(at: GitIn, ref: string): Promise<string | null> {
  const ask = (...args: string[]) => gitAnswer(at, ['rev-parse', '--verify', '--quiet', ...args])
  const sha = await ask(`${ref}^{commit}`)
  if (sha) return sha
  const nameThere = await ask('--symbolic-full-name', ref)
  return nameThere ? (await at.run(['rev-list', '--no-walk', nameThere])).trim() || null : null
}

export async function gitIgnoredPaths(at: GitIn): Promise<string[]> {
  const raw = await at.run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
  return raw.split('\0').filter(Boolean)
}

export async function gitIgnoredEntries(at: GitIn, limit = 50): Promise<{ path: string; bytes: number | null }[]> {
  const { cwd } = at
  if (!(await isRepo(at))) return []
  const paths = (await gitIgnoredPaths(at).catch(() => [])).filter((p) => !p.endsWith('.DS_Store'))
  if (paths.length === 0) return []

  const listed = paths.slice(0, limit)
  const sizes = traitsFor().measuresWithDu ? await duSizes(cwd, listed) : await walkedSizes(cwd, listed)

  return paths
    .slice(0, limit)
    .map((p) => ({ path: p, bytes: sizes.get(p.replace(/\/$/, '')) ?? null }))
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
}

export async function gitBranches(at: GitIn): Promise<GitBranch[]> {
  if (!(await isRepo(at))) return []
  const stdout = await at.run(['branch', '--all', '--format=%(refname)\x1f%(HEAD)\x1f%(upstream:short)'])
  const out: GitBranch[] = []
  for (const line of stdout.split('\n')) {
    const [ref = '', head = '', upstream = ''] = line.split('\x1f')
    const remote = ref.startsWith('refs/remotes/')
    if (!remote && !ref.startsWith('refs/heads/')) continue
    const name = ref.slice(remote ? 'refs/remotes/'.length : 'refs/heads/'.length)
    if (remote && name.endsWith('/HEAD')) continue
    out.push({ name, current: head.trim() === '*', remote, upstream: upstream || undefined })
  }
  return out
}
