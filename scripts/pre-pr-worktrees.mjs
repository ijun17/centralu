// The temporary worktrees `pnpm pre-pr` checks commits in (scripts/pre-pr.mjs), their dependency links, and taking them away
// again without reaching through a link into the checkout's own node_modules.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { runTool } from './interrupts.mjs'
import { tail } from './pre-pr-reports.mjs'

export const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANG: 'C' }

export function git(cwd, args, env = {}) {
  return runTool('git', args, { cwd, encoding: 'utf8', env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
}

/** A file's text at a commit, as committed; null where the commit has no such file */
export function textAtCommit(root, commit, path) {
  try {
    return git(root, ['show', `${commit}:${path}`])
  } catch (e) {
    if (/does not exist|exists on disk, but not in/.test(String(e.stderr ?? ''))) return null
    throw e
  }
}

/** dependency-cruiser's JSON of the checkout at `dir`, with the repository's config, as `pnpm depcruise` runs it */
export function depcruise(dir) {
  const args = [join(dir, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs'), 'packages', 'apps', '--config', 'tooling/dependency-cruiser.cjs', '--output-type', 'json']
  let out
  try {
    out = runTool(process.execPath, args, { cwd: dir, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch (e) {
    // It exits non-zero when a rule at error severity fails, with the JSON still on stdout
    out = String(e.stdout ?? '')
  }
  return JSON.parse(out.slice(out.indexOf('{')))
}

/** The files that differ from `from` to `to` (commits), each `{ status, path }` with git's one-letter status; renames as a deletion and an addition. */
export function nameStatus(root, from, to) {
  const parts = git(root, ['diff', '--name-status', '--no-renames', '-z', from, to]).split('\0').filter(Boolean)
  const out = []
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i][0], path: parts[i + 1] })
  return out
}

/**
 * The pnpm to install with: the one running `pnpm pre-pr` (npm_execpath), else `pnpm` on PATH. A
 * machine can have more than one, and the first on PATH need not be the version the repository pins.
 */
export function pnpm(args, dir) {
  const self = process.env.npm_execpath
  const opts = { cwd: dir, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }
  try {
    if (self && /pnpm/i.test(self)) return /\.[cm]?js$/.test(self) ? runTool(process.execPath, [self, ...args], opts) : runTool(self, args, opts)
    // pnpm is a .cmd on Windows, which only a shell starts; the arguments are fixed words
    return runTool('pnpm', args, { ...opts, shell: process.platform === 'win32' })
  } catch (e) {
    throw new Error(`pnpm ${args.join(' ')} failed in ${dir}:\n${tail(`${e.stdout ?? ''}${e.stderr ?? ''}`)}`)
  }
}

/**
 * A path as the file system names it: links followed, and on Windows the 8.3 short names
 * (`RUNNER~1`) written out. tsc compares files by the path it reached them by, so one folder reached by two
 * spellings (a temporary folder named in its short form, and a link's target in its long form) is two
 * folders and one class has two declarations (#1254). A path that does not exist is answered as it is.
 */
export function canonical(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** The lockfile a checkout's last `pnpm install` installed: pnpm's copy of it. */
export const INSTALLED_LOCK = 'node_modules/.pnpm/lock.yaml'

/** The folders named node_modules in a checkout: its root's and each workspace package's (two levels down). */
export function nodeModulesDirs(root) {
  const found = []
  const walk = (rel, depth) => {
    if (existsSync(join(root, rel, 'node_modules'))) found.push(rel ? `${rel}/node_modules` : 'node_modules')
    if (depth === 2) return
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(rel ? `${rel}/${e.name}` : e.name, depth + 1)
    }
  }
  walk('', 0)
  return found
}

/** A link to a folder: a junction on Windows (no privilege needed), a symbolic link elsewhere */
const FOLDER_LINK = process.platform === 'win32' ? 'junction' : 'dir'

/**
 * Gives a worktree the checkout's installed dependencies without installing (#1254): each node_modules
 * folder of the checkout (see {@link nodeModulesDirs}) is mirrored as a real folder of links, and a link
 * that leads to a package of the workspace points at that package in the worktree, not in the checkout.
 * Linking the folder itself would make tsc follow `@cc/platform` back to the checkout's
 * sources while the worktree's own files stay where they are: one class with two declarations, and
 * `Types have separate declarations of a private property`. Any other link (pnpm's store, a plain
 * folder) points at what it is in the checkout; plain files (pnpm's state) are not given. A folder of the
 * checkout that the worktree has no place for is left out, as is a workspace package the worktree lacks.
 * Running it again over what is there (after the links were taken away) fills in what is missing.
 * Answers how many folders were mirrored. removeWorktree takes every link away before the worktree goes. The merge queue
 * has its own (project-board's queue-conflict.mjs), not shared: that app imports nothing outside its folder, and its
 * regenerating needs pnpm's state files copied, where this one gives none and resolves every path to its real spelling.
 */
export function mirrorModules(root, worktree, folders = nodeModulesDirs(root)) {
  // Every path below is the file system's own spelling of it, whatever way the caller named the folders (canonical)
  const rootReal = canonical(root)
  const dir = canonical(worktree)
  const inWorkspace = (target) => {
    const rel = relative(rootReal, target)
    return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && !rel.split(sep).includes('node_modules') ? rel : null
  }
  const link = (target, path) => {
    let st
    try {
      st = statSync(target)
    } catch {
      return // dangling: nothing to give
    }
    // A junction cannot lead to a file (on Windows it is made without a word, and reads as nothing): a copy does
    if (st.isDirectory()) symlinkSync(target, path, FOLDER_LINK)
    else if (st.isFile()) copyFileSync(target, path)
  }
  const mirror = (src, dst) => {
    mkdirSync(dst, { recursive: true })
    for (const e of readdirSync(src, { withFileTypes: true })) {
      const s = join(src, e.name)
      const d = join(dst, e.name)
      const isLink = lstatSync(s).isSymbolicLink()
      // A scope (@cc, @types) holds links of its own, which may be workspace packages
      if (!isLink && e.isDirectory() && e.name.startsWith('@')) {
        mirror(s, d)
        continue
      }
      // What is there already stays: prepare runs again after the links were taken away (the revert check),
      // which leaves these folders, and their scopes, as real and empty ones
      if (lstatSync(d, { throwIfNoEntry: false })) continue
      if (isLink) {
        let target
        try {
          target = realpathSync.native(s)
        } catch {
          continue
        }
        const rel = inWorkspace(target)
        if (!rel) link(target, d)
        else if (existsSync(join(dir, rel))) link(join(dir, rel), d)
      } else if (e.isDirectory()) link(s, d)
      // A plain file is pnpm's state (.modules.yaml, naming the checkout's store): not copied, since a
      // pnpm install into the worktree would trust it and tsc, vitest and dependency-cruiser do not read it
    }
  }
  let n = 0
  for (const rel of folders) {
    const at = join(dir, rel)
    if (!existsSync(dirname(at))) continue
    mirror(join(rootReal, rel), at)
    n++
  }
  return n
}
/** Every run keeps its worktrees in one folder of the temporary folder, named after the run. */
const RUN_PREFIX = 'cc-pre-pr-'
export const runDir = (id) => join(canonical(tmpdir()), `${RUN_PREFIX}${id}`)

/**
 * Removes every link (a symlink, or a junction on Windows) under `dir` down to `depth` levels,
 * without ever following one. The dependency links a worktree gets lead into the checkout's own
 * node_modules: a recursive delete that followed one would empty the checkout's dependencies. The
 * default reaches the deepest of them: packages/ui/node_modules/@cc/core, five levels down (see
 * {@link mirrorModules}). A `.pnpm` folder is a real one only where pnpm installed into the worktree,
 * and its links lead inside it: they are left to the removal of the folder.
 */
export function unlinkLinks(dir, depth = 5, keep = () => false) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let n = 0
  for (const e of entries) {
    const p = join(dir, e.name)
    let st
    try {
      st = lstatSync(p)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) {
      if (keep(p)) continue
      unlinkSync(p)
      n++
    } else if (st.isDirectory() && depth > 1 && e.name !== '.git' && e.name !== '.pnpm') {
      n += unlinkLinks(p, depth - 1, keep)
    }
  }
  return n
}

/**
 * Takes out the links under `worktree` that lead outside it, or nowhere (see {@link unlinkLinks}): the mirrored ones, into the
 * checkout. pnpm's own links of an install into the worktree lead inside it and stay: without them its next install answers
 * "Already up to date" and links nothing again, and vitest is gone (#2611). Answers how many went.
 */
export function unlinkLinksOut(worktree) {
  const home = canonical(worktree)
  const inside = (p) => {
    let target
    try {
      target = realpathSync.native(p)
    } catch {
      return false
    }
    const rel = relative(home, target)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }
  return unlinkLinks(home, 5, inside)
}

/** Whether pnpm installed into the worktree itself: its `.pnpm` is a folder of its own, not a mirrored link into the checkout */
export function installedHere(worktree) {
  const st = lstatSync(join(worktree, 'node_modules', '.pnpm'), { throwIfNoEntry: false })
  return Boolean(st?.isDirectory())
}

/**
 * Takes one worktree of a run away, links first. Answers what went wrong, or null. Only a worktree in one of pre-pr's own run
 * folders (`runDir`): its removal forces git and falls back to a recursive delete, which anywhere else could take a checkout.
 */
export function removeWorktree(wt, root) {
  const run = dirname(canonical(wt))
  if (!basename(run).startsWith(RUN_PREFIX) || dirname(run) !== canonical(tmpdir())) return `${wt}: not in one of pre-pr's own run folders (${runDir('<run id>')}), so it is not removed`
  try {
    unlinkLinks(wt)
    // A second look finds nothing, or nothing is removed: never a recursive delete with a link inside
    if (unlinkLinks(wt) !== 0) throw new Error('a link came back')
  } catch (err) {
    return `${wt}: its dependency links could not be removed (${err.message}); remove the links, then the folder`
  }
  try {
    git(root, ['worktree', 'remove', '--force', wt])
  } catch {
    rmSync(wt, { recursive: true, force: true })
  }
  return null
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** Where a run keeps the heads of the open pull requests it fetched (runGuards, pre-pr-open-prs.mjs): `<GUARD_REFS>/<run id>/<number>` */
export const GUARD_REFS = 'refs/centralu-pre-pr-guards'

/** The refs of the checkout at `root` under `prefix`; none when the checkout is gone */
function refsUnder(root, prefix) {
  try {
    return git(root, ['for-each-ref', '--format=%(refname)', `${prefix}/`]).split('\n').filter(Boolean)
  } catch {
    return []
  }
}

function deleteRefs(root, refs) {
  for (const ref of refs) {
    try {
      git(root, ['update-ref', '-d', ref])
    } catch {
      // gone already: a sweep and the run itself may both reach it
    }
  }
}

/** Deletes the guard refs of the run `runId`: the run itself when its guards are done, or whoever removes what it left */
export const removeGuardRefs = (root, runId) => deleteRefs(root, refsUnder(root, `${GUARD_REFS}/${runId}`))

/** The pid in a run id of pre-pr (`<pid>-<ms>`) or of the board (`board-<pid>-<n>`, its pre-pr.mjs); null in any other */
const pidOf = (id) => Number(/^(?:board-)?(\d+)-\d+$/.exec(id)?.[1]) || null

/**
 * Deletes the guard refs of every run whose folder is gone and whose process is: a run killed after it fetched, whose folder
 * was removed by hand. A run makes its folder before it fetches and removes its refs before its folder. Its folder is looked
 * for in this process's temporary folder, so a run started with another TMPDIR is kept by its pid. Answers those runs' ids.
 */
export function sweepGuardRefs(root) {
  const byRun = Map.groupBy(refsUnder(root, GUARD_REFS), (ref) => ref.slice(GUARD_REFS.length + 1).split('/')[0])
  const gone = [...byRun.keys()].filter((id) => pidOf(id) && !alive(pidOf(id)) && !existsSync(runDir(id)))
  for (const id of gone) deleteRefs(root, byRun.get(id))
  return gone
}

/**
 * Takes a run away: its guard refs, then the links in each worktree, then the worktree (through git, so
 * the checkout forgets it), then the folder. Safe on a run that died halfway: it reads nothing but
 * the folder and the refs. Answers what it could not remove.
 */
export function removeRun(dir, root) {
  const left = []
  removeGuardRefs(root, basename(dir).slice(RUN_PREFIX.length))
  if (!existsSync(dir)) return left
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('wt-')) continue
    const problem = removeWorktree(join(dir, e.name), root)
    if (problem) left.push(problem)
  }
  if (!left.length) rmSync(dir, { recursive: true, force: true })
  try {
    git(root, ['worktree', 'prune'])
  } catch {
    // the checkout may be gone; nothing of it to forget then
  }
  return left
}

/** Removes the folders of earlier runs on this checkout whose process is gone (killed, or the machine slept through a timeout). */
export function sweepStale(root, { isAlive = alive } = {}) {
  const swept = []
  const temp = canonical(tmpdir())
  for (const name of readdirSync(temp)) {
    if (!name.startsWith(RUN_PREFIX)) continue
    const dir = join(temp, name)
    let owner
    try {
      owner = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'))
    } catch {
      continue
    }
    if (resolve(owner.root ?? '') !== resolve(root) || isAlive(owner.pid)) continue
    if (!removeRun(dir, root).length) swept.push(dir)
  }
  return swept
}