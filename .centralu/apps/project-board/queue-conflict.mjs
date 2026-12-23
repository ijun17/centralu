import { now } from './clock.mjs'
import { runProgram } from './system.mjs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { GitError, fetchRefs, git, isAncestor, remoteFor, topLevel } from './git.mjs'
import { pathMatches } from './versions.mjs'
import { alive, listSome, short } from './util.mjs'

const REF_SPACE = 'refs/centralu-queue'
const TMP_PREFIX = 'centralu-queue-merge-'
const HOOKS_OFF = ['-c', 'core.hooksPath=/dev/null']
const MARKER = /^(?:<{7}|>{7})(?: |$)/m

const matches = (patterns, path) => (patterns ?? []).some((p) => pathMatches(p, path))
const commandLine = (argv) => argv.join(' ')

export function conflictPlan(files, { mechanical = [], never = [] } = {}) {
  const barred = files.filter((f) => matches(never, f))
  const other = files.filter((f) => !barred.includes(f) && !mechanical.some((e) => matches(e.files, f)))
  if (barred.length || other.length) return { handoff: true, never: barred, other }
  const entries = mechanical.filter((e) => files.some((f) => matches(e.files, f)))
  const seen = new Set()
  const commands = []
  for (const argv of entries.flatMap((e) => e.run ?? [])) {
    const key = JSON.stringify(argv)
    if (!seen.has(key)) (seen.add(key), commands.push(argv))
  }
  return { handoff: false, entries, commands }
}

function planWhy(plan) {
  const parts = []
  if (plan.never.length) parts.push(`${listSome(plan.never, 6)} ${plan.never.length === 1 ? 'is' : 'are'} never regenerated (project.json queue.conflicts.never)`)
  if (plan.other.length) parts.push(`${listSome(plan.other, 6)} ${plan.other.length === 1 ? 'is' : 'are'} not on project.json's list of mechanical files (queue.conflicts.mechanical)`)
  return parts.join('; ')
}

const COMMAND_ENV = new Set(
  [
    'PATH',
    'PATHEXT',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'TMPDIR',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'SYSTEMDRIVE',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'USER',
    'LOGNAME',
    'SHELL',
    'XDG_CACHE_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'CARGO_HOME',
    'RUSTUP_HOME',
    'RUSTUP_TOOLCHAIN',
    'PNPM_HOME',
    'COREPACK_HOME',
  ].map((k) => k.toUpperCase()),
)
export function commandEnv(env = process.env) {
  const out = {}
  for (const [k, v] of Object.entries(env)) if (COMMAND_ENV.has(k.toUpperCase()) && v !== undefined) out[k] = v
  out.CI = '1'
  return out
}

const LINK = process.platform === 'win32' ? 'junction' : 'dir'

export async function dropLinks(dir) {
  let names
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  for (const name of names) {
    const path = join(dir, name)
    const st = await lstat(path).catch(() => null)
    if (!st) continue
    if (st.isSymbolicLink()) await unlink(path).catch(() => rmdir(path).catch(() => {}))
    else if (st.isDirectory() && name !== '.git' && name !== '.pnpm') await dropLinks(path)
  }
}

async function sameLock(root, tmp, mainTip) {
  try {
    await lstat(join(root, 'node_modules', '.modules.yaml'))
    const [merged, main, checkout] = await Promise.all([
      git(tmp, ['hash-object', 'pnpm-lock.yaml']),
      git(tmp, ['rev-parse', `${mainTip}:pnpm-lock.yaml`]),
      git(root, ['hash-object', 'pnpm-lock.yaml']),
    ])
    return merged.trim() === main.trim() && main.trim() === checkout.trim()
  } catch {
    return false
  }
}

async function mirrorModules(root, tmp) {
  const rootReal = await realpath(root)
  const inWorkspace = (target) => {
    const rel = relative(rootReal, target)
    return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && !rel.split(sep).includes('node_modules') ? rel : null
  }
  const link = async (target, path) => {
    try {
      await symlink(target, path, LINK)
    } catch {
      await copyFile(target, path).catch(() => {})
    }
  }
  const mirror = async (src, dst) => {
    await mkdir(dst, { recursive: true })
    for (const name of await readdir(src)) {
      const s = join(src, name)
      const d = join(dst, name)
      const st = await lstat(s)
      if (st.isSymbolicLink()) {
        const target = await realpath(s).catch(() => null)
        if (!target) continue
        const rel = inWorkspace(target)
        await link(rel ? join(tmp, rel) : target, d)
      } else if (st.isDirectory()) {
        if (name.startsWith('@')) await mirror(s, d)
        else await link(s, d)
      } else if (st.isFile()) await copyFile(s, d)
    }
  }
  const packages = (await git(tmp, ['ls-files', '-z', '--', 'package.json', '*/package.json']))
    .split('\0')
    .filter((p) => p && !p.split('/').includes('node_modules'))
    .map((p) => dirname(p))
  let count = 0
  for (const dir of new Set(packages)) {
    const src = join(root, dir, 'node_modules')
    const st = await lstat(src).catch(() => null)
    if (!st?.isDirectory()) continue
    await mirror(src, join(tmp, dir, 'node_modules'))
    count += 1
  }
  return count
}

export async function sweep(root, base = tmpdir()) {
  const names = await readdir(base).catch(() => [])
  for (const name of names.filter((n) => n.startsWith(TMP_PREFIX))) {
    const pid = Number(name.slice(TMP_PREFIX.length).split('-')[0])
    if (pid !== process.pid && alive(pid)) continue
    const path = join(base, name)
    await dropLinks(path)
    await git(root, ['worktree', 'remove', '--force', path]).catch(() => {})
    await rm(path, { recursive: true, force: true }).catch(() => {})
  }
  await git(root, ['worktree', 'prune']).catch(() => {})
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', REF_SPACE]).catch(() => '')).split('\n').filter(Boolean)
  for (const r of refs) await git(root, ['update-ref', '-d', r]).catch(() => {})
}

const numstat = (text) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [a, r, ...f] = l.split('\t')
      return { file: f.join('\t'), added: a === '-' ? null : Number(a), removed: r === '-' ? null : Number(r) }
    })
export const statLine = (s) => `${s.file} ${s.added === null ? '(binary)' : `+${s.added} -${s.removed}`}`

function run(cwd, argv, timeoutMs, extraEnv = {}) {
  const once = (file, args, extra = {}) =>
    runProgram(file, args, { cwd, timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...commandEnv(), ...extraEnv }, ...extra })
  const [file, ...args] = argv
  return once(file, args).catch((e) => {
    if (process.platform !== 'win32' || !['ENOENT', 'EINVAL'].includes(e.code)) throw e
    const quoted = argv.map((a) => (/^[\w./:=@+-]+$/.test(a) ? a : `"${a}"`)).join(' ')
    return once(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${quoted}"`], { windowsVerbatimArguments: true })
  })
}

const lastLine = (s) =>
  String(s ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? ''

function failure(argv, e, timeoutMs) {
  if (e.killed) return `${commandLine(argv)} did not finish within ${Math.round(timeoutMs / 60_000)} minutes`
  if (e.code === 'ENOENT') return `${argv[0]} was not found`
  const said = lastLine(e.stderr) || lastLine(e.stdout)
  return `${commandLine(argv)} failed (exit ${e.code ?? '?'})${said ? `: ${said.length > 200 ? `${said.slice(0, 199)}…` : said}` : ''}`
}

const ancestor = (dir, a, b) => isAncestor(dir, a, b).catch(() => false)

export async function landedUnder(dir, landed, branchTip, mainTip) {
  let best = null
  for (const l of landed ?? []) {
    if (!l?.head || l.head === branchTip) continue
    if (!(await ancestor(dir, l.head, branchTip)) || (await ancestor(dir, l.head, mainTip))) continue
    if (!best || (await ancestor(dir, best.head, l.head))) best = l
  }
  return best
}

async function restack({ root, tmp, remote, branch, branchTip, mainTip, defaultBranch, under, renew, clock, steps, handoff }) {
  const started = clock()
  const how = `git rebase --onto ${defaultBranch} ${short(under.head)}`
  try {
    await git(tmp, [...HOOKS_OFF, 'rebase', '--onto', mainTip, under.head])
  } catch (e) {
    const files = (await git(tmp, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean)
    await git(tmp, ['rebase', '--abort']).catch(() => {})
    if (!files.length) throw e
    steps.push({ step: 'rebase', ms: clock() - started, files, dropped: under.pr, onto: mainTip })
    return handoff(
      `#${under.pr} landed as a squash, and ${branch} still carries its original commits; the queue rebased ${branch} onto ${defaultBranch} without them (${how}), and that conflicts too. It pushed nothing.`,
      files,
      `Rebase ${branch} onto ${defaultBranch} without #${under.pr}'s commits (git rebase --onto origin/${defaultBranch} ${under.head}), resolve the conflicts and push with --force-with-lease; conflicted files: ${files.join(', ')}.`,
    )
  }
  const sha = (await git(tmp, ['rev-parse', 'HEAD'])).trim()
  steps.push({ step: 'rebase', ms: clock() - started, files: [], dropped: under.pr, onto: mainTip, sha })
  if (sha === mainTip) return handoff(`#${under.pr} landed as a squash, and once its commits are dropped from ${branch} (${how}) nothing of its own is left. It pushed nothing; close it if it is done.`)
  if (!renew()) return { outcome: 'yielded' }
  const pushing = clock()
  try {
    await git(root, ['push', '--quiet', `--force-with-lease=refs/heads/${branch}:${branchTip}`, remote, `${sha}:refs/heads/${branch}`])
  } catch (e) {
    const [tip] = await fetchRefs(root, remote, [`refs/heads/${branch}`], REF_SPACE).catch(() => [null])
    if (tip && tip !== branchTip) {
      steps.push({ step: 'superseded', ms: clock() - pushing, sha, tip })
      return { outcome: 'superseded', tip, files: [], steps }
    }
    return handoff(`The queue rebased ${branch} onto ${defaultBranch} without #${under.pr}'s commits (${how}), but pushing ${short(sha)} failed: ${e.message}`)
  }
  steps.push({ step: 'push', ms: clock() - pushing, sha, lease: true })
  return { outcome: 'pushed', sha, files: [], steps, dropped: under.pr }
}

export async function mergeMain({ repo, pr, defaultBranch, dir, conflicts, renew, landed = [], clock = now }) {
  const branch = pr.headRefName
  const steps = []
  const handoff = (why, files = [], instruction = null) => ({ outcome: 'handoff', files, why, steps, ...(instruction ? { instruction } : {}) })
  if (!dir) return handoff('The queue has no checkout to merge it in.')
  let root
  try {
    root = await topLevel(dir)
  } catch (e) {
    return handoff(`The queue could not merge ${defaultBranch} into it itself: ${dir} is not a git checkout (${e.message}).`)
  }
  const remote = await remoteFor(root, repo)
  if (!remote) return handoff(`The queue could not merge ${defaultBranch} into it itself: the checkout at ${root} has no remote for github.com/${repo}.`)
  let tmp = null
  const started = clock()
  await sweep(root)
  try {
    const [mainTip, branchTip] = await fetchRefs(root, remote, [`refs/heads/${defaultBranch}`, `refs/heads/${branch}`], REF_SPACE)
    if (branchTip !== pr.headRefOid) return { outcome: 'moved' }
    tmp = await mkdtemp(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`))
    await git(root, [...HOOKS_OFF, 'worktree', 'add', '--detach', '--quiet', tmp, branchTip])
    const under = await landedUnder(tmp, landed, branchTip, mainTip)
    if (under) return await restack({ root, tmp, remote, branch, branchTip, mainTip, defaultBranch, under, renew, clock, steps, handoff })
    const message = `Merge ${defaultBranch} into ${branch}`
    let files = []
    try {
      await git(tmp, [...HOOKS_OFF, 'merge', '--no-ff', '--no-edit', '-m', message, mainTip])
    } catch (e) {
      files = (await git(tmp, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean)
      if (!files.length) throw e
    }
    if (!files.length && (await git(tmp, ['rev-parse', 'HEAD'])).trim() === branchTip)
      return handoff(`GitHub says it conflicts, but ${defaultBranch} at ${short(mainTip)} is already merged into ${branch}, so the queue has nothing to push. Look at the pull request on GitHub.`)
    steps.push({ step: 'merge', ms: clock() - started, files, main: mainTip })
    const plan = conflictPlan(files, conflicts)
    if (plan.handoff) {
      await git(tmp, ['merge', '--abort']).catch(() => {})
      return handoff(`The queue merged ${defaultBranch} into ${branch} itself, and pushed nothing: ${planWhy(plan)}.`, files)
    }
    let sha
    if (files.length) {
      const regenerating = clock()
      for (const f of files) {
        await git(tmp, ['checkout', '--theirs', '--', f]).catch(() => git(tmp, ['rm', '--quiet', '--', f]))
      }
      const timeoutMs = conflicts.timeoutMs ?? 30 * 60_000
      let modules = null
      const prepare = async () => {
        if (modules) return
        modules = 'installed'
        if (!(await sameLock(root, tmp, mainTip))) return
        try {
          await mirrorModules(root, tmp)
          modules = 'linked'
        } catch {
          await dropLinks(tmp)
        }
      }
      for (const argv of plan.commands) {
        const install = argv[0] === 'pnpm' && argv[1] === 'install'
        const lockfileOnly = install && argv.includes('--lockfile-only')
        if (!lockfileOnly) await prepare()
        if (install && !lockfileOnly && modules === 'linked') continue
        try {
          await run(tmp, argv, timeoutMs, { CC_LINT_BASE: mainTip })
        } catch (e) {
          await git(tmp, ['merge', '--abort']).catch(() => {})
          return handoff(`The queue merged ${defaultBranch} into ${branch} itself and could not regenerate ${listSome(files, 6)}: ${failure(argv, e, timeoutMs)}. It pushed nothing.`, files)
        }
      }
      const changed = (await git(tmp, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']))
        .split('\0')
        .filter(Boolean)
        .map((l) => l.slice(3))
      const named = changed.filter((p) => files.includes(p) || plan.entries.some((e) => matches(e.files, p)))
      if (named.length) await git(tmp, ['add', '-A', '--', ...named])
      const left = (await git(tmp, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean)
      const marked = []
      for (const f of files) {
        const text = await readFile(join(tmp, f), 'utf8').catch(() => '')
        if (MARKER.test(text)) marked.push(f)
      }
      if (left.length || marked.length) {
        await git(tmp, ['merge', '--abort']).catch(() => {})
        return handoff(`The queue merged ${defaultBranch} into ${branch} itself and ran ${plan.commands.map(commandLine).join(', ')}, but ${listSome([...new Set([...left, ...marked])], 6)} still conflict${left.length + marked.length === 1 ? 's' : ''}. It pushed nothing.`, files)
      }
      const extra = named.filter((p) => !files.includes(p))
      const stat = numstat(await git(tmp, ['diff', '--cached', '--numstat', '--no-renames', mainTip, '--', ...files, ...extra]))
      const body = [
        `The merge queue merged ${defaultBranch} and regenerated ${listSome(files, 6)} with ${plan.commands.map(commandLine).join(', ')} (project.json queue.conflicts.mechanical, #1182).${extra.length ? ` The commands also changed ${listSome(extra, 6)}, which did not conflict.` : ''}`,
        '',
        `Regenerated, against ${defaultBranch} at ${short(mainTip)}:`,
        ...(stat.length ? stat.map((x) => `  ${statLine(x)}`) : ['  no change']),
      ].join('\n')
      await git(tmp, [...HOOKS_OFF, 'commit', '--quiet', '-F', '-'], { input: `${message}\n\n${body}\n` })
      steps.push({ step: 'regenerate', ms: clock() - regenerating, files, ...(extra.length ? { also: extra } : {}), commands: plan.commands.map(commandLine), stat, modules })
    }
    sha = (await git(tmp, ['rev-parse', 'HEAD'])).trim()
    if (!renew()) return { outcome: 'yielded' }
    const pushing = clock()
    try {
      await git(root, ['push', '--quiet', remote, `${sha}:refs/heads/${branch}`])
    } catch (e) {
      const [tip] = await fetchRefs(root, remote, [`refs/heads/${branch}`], REF_SPACE).catch(() => [null])
      if (tip && tip !== branchTip) {
        steps.push({ step: 'superseded', ms: clock() - pushing, sha, tip })
        return { outcome: 'superseded', tip, files, steps }
      }
      return handoff(`The queue merged ${defaultBranch} into ${branch} itself${files.length ? ' and regenerated the mechanical files' : ''}, but pushing ${short(sha)} failed: ${e.message}`, files)
    }
    steps.push({ step: 'push', ms: clock() - pushing, sha })
    return { outcome: 'pushed', sha, files, steps }
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    return handoff(`The queue could not merge ${defaultBranch} into ${branch} itself: ${e.message}`)
  } finally {
    if (tmp) {
      await dropLinks(tmp)
      await git(root, ['worktree', 'remove', '--force', tmp]).catch(() => {})
      await rm(tmp, { recursive: true, force: true }).catch(() => {})
      await git(root, ['worktree', 'prune']).catch(() => {})
    }
  }
}
