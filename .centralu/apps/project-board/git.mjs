import { runProgram } from './system.mjs'
import { stat } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'

export class GitError extends Error {
  constructor(message, stderr = '', code = null) {
    super(message)
    this.stderr = stderr
    this.code = code
  }
}

const UNREACHABLE = new RegExp(
  [
    'could not resolve host',
    'failed to connect',
    'connection (?:timed out|refused|reset)',
    'network is unreachable',
    'temporary failure in name resolution',
    'early eof',
    'hung up unexpectedly',
    'operation timed out',
    'ssl_error_syscall',
    'returned error: (?:408|429|5\\d\\d)\\b',
    'rpc failed; curl (?:18|28|52|55|56)\\b',
    'did not finish within',
  ].join('|'),
  'i',
)

export const isNetworkFailure = (e) => e instanceof GitError && UNREACHABLE.test(`${e.message}
${e.stderr}`)

const firstLine = (s) =>
  String(s ?? '')
    .split('\n')
    .map((l) => l.replace(/^(?:fatal|error):\s*/, '').trim())
    .find(Boolean) ?? ''

export const isFolder = (dir) =>
  stat(dir).then(
    (s) => s.isDirectory(),
    () => false,
  )

export async function git(cwd, args, { input, timeoutMs = 120_000, env } = {}) {
  try {
    const { stdout } = await runProgram('git', args, { cwd, timeoutMs, input, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', LC_ALL: 'C', LANG: 'C', ...env } })
    return stdout
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new GitError(
        cwd !== undefined && !(await isFolder(cwd))
          ? `${cwd} is not a folder on the computer this app runs on.`
          : 'git was not found on this machine.',
      )
    }
    if (error.killed) throw new GitError(`git ${args[0]} did not finish within ${Math.round(timeoutMs / 1000)} s.`)
    const verb = args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? ''
    throw new GitError(`git ${verb} failed: ${firstLine(error.stderr) || firstLine(error.stdout) || `exit ${error.code}`}`, error.stderr, error.code)
  }
}

const out = async (cwd, args) => (await git(cwd, args)).trim()

export const topLevel = async (dir) => resolvePath(await out(dir, ['rev-parse', '--show-toplevel']))

export async function remoteFor(dir, repo) {
  let text = ''
  try {
    text = await git(dir, ['config', '--get-regexp', '^remote\\..*\\.url$'])
  } catch {
    return null
  }
  const [owner, name] = repo.toLowerCase().split('/')
  const re = new RegExp(`github\\.com[:/]+${owner.replace(/[.]/g, '\\.')}/${name.replace(/[.]/g, '\\.')}(?:\\.git)?/?$`, 'i')
  for (const line of text.split('\n')) {
    const m = /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim())
    if (m && re.test(m[2])) return m[1]
  }
  return null
}

export async function remoteHas(dir, remote, ref) {
  let listed
  try {
    listed = await git(dir, ['ls-remote', '--exit-code', remote, ref])
  } catch (e) {
    if (e instanceof GitError && e.code === 2) return false
    throw e
  }
  return listed.split('\n').some((line) => line.trimEnd().endsWith(`\t${ref}`))
}

export async function fetchRefs(dir, remote, refs, space = 'refs/centralu-restack') {
  const names = refs.map((_, i) => `${space}/${i}`)
  const specs = refs.map((r, i) => `+${r}:${names[i]}`)
  try {
    await git(dir, ['fetch', '--no-tags', '--quiet', remote, ...specs])
    return await Promise.all(names.map((n) => out(dir, ['rev-parse', '--verify', `${n}^{commit}`])))
  } finally {
    for (const n of names) await git(dir, ['update-ref', '-d', n]).catch(() => {})
  }
}

export async function isAncestor(dir, a, b) {
  try {
    await git(dir, ['merge-base', '--is-ancestor', a, b])
    return true
  } catch (e) {
    if (e.code === 1) return false
    throw e
  }
}

export const treeOf = (dir, commit) => out(dir, ['rev-parse', `${commit}^{tree}`])
export const changedFiles = async (dir, a, b) => (await out(dir, ['diff', '--name-only', '--no-renames', a, b])).split('\n').filter(Boolean)
export const commitCount = async (dir, range) => Number(await out(dir, ['rev-list', '--count', range]))

export async function patchId(dir, a, b) {
  const diff = await git(dir, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--full-index', '--unified=0', a, b])
  if (!diff.trim()) return ''
  return (await git(dir, ['patch-id', '--stable'], { input: diff })).trim().split(/\s+/)[0] ?? ''
}

export const changes = async (dir) =>
  (await git(dir, ['status', '--porcelain', '--untracked-files=normal']))
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.slice(3))

export async function remoteRefs(dir, remote, prefix) {
  const text = await git(dir, ['ls-remote', '--quiet', remote, `${prefix}*`])
  const refs = new Map()
  for (const line of text.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/)
    if (!sha || !ref?.startsWith(prefix)) continue
    const peeled = ref.endsWith('^{}')
    const name = ref.slice(prefix.length).replace(/\^\{\}$/, '')
    if (peeled || !refs.has(name)) refs.set(name, sha)
  }
  return [...refs].map(([name, sha]) => ({ name, sha }))
}

export async function showFile(dir, rev, path) {
  const spec = `${rev}:${path}`
  if (rev.startsWith('-')) throw new GitError(`git cannot read ${spec}: ${rev} is not a revision`)
  const named = async (name) => {
    try {
      await git(dir, ['rev-parse', '--verify', '--quiet', name])
      return true
    } catch (e) {
      if (e instanceof GitError && e.code === 1) return false
      throw e
    }
  }
  const absent = async () => {
    if (!(await named(`${rev}^{tree}`))) throw new GitError(`git cannot read ${spec}: ${rev} is not a commit of this repository`)
    return null
  }
  if (/[\r\n]/.test(path)) {
    if (!(await named(spec))) return absent()
    return git(dir, ['show', spec])
  }
  const answer = await git(dir, ['cat-file', '--batch'], { input: `${spec}\n` })
  const header = answer.slice(0, answer.indexOf('\n'))
  if (header.endsWith(' missing')) {
    if (await named(spec)) throw new GitError(`git cannot read ${spec}: the tree names it, but its object cannot be read`)
    return absent()
  }
  const found = /^[0-9a-f]{40,64} (\w+) \d+$/.exec(header)
  if (!found) throw new GitError(`git cat-file could not read ${spec}: ${header}`)
  if (found[1] !== 'blob') return git(dir, ['show', spec])
  return answer.slice(header.length + 1, -1)
}

export const filesAt = async (dir, rev) => (await git(dir, ['ls-tree', '-r', '--name-only', '-z', rev])).split('\0').filter(Boolean)

export const subjects = async (dir, from, to) =>
  (await git(dir, ['log', '--first-parent', '--format=%s', from ? `${from}..${to}` : to])).split('\n').filter(Boolean)

export async function tagObject(dir, commit, name, message) {
  const tagger = await out(dir, ['var', 'GIT_COMMITTER_IDENT'])
  return (await git(dir, ['mktag'], { input: `object ${commit}\ntype commit\ntag ${name}\ntagger ${tagger}\n\n${message.replace(/\s+$/, '')}\n` })).trim()
}

export const pushRef = (dir, remote, sha, ref) => git(dir, ['push', '--quiet', remote, `${sha}:${ref}`])
export const deleteRemoteBranch = (dir, remote, branch) => git(dir, ['push', '--quiet', remote, `:refs/heads/${branch}`])
