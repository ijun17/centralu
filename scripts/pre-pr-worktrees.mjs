import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { runTool } from './interrupts.mjs'
import { tail } from './pre-pr-reports.mjs'

export const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANG: 'C' }

export function git(cwd, args, env = {}) {
  return runTool('git', args, { cwd, encoding: 'utf8', env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
}

export function textAtCommit(root, commit, path) {
  try {
    return git(root, ['show', `${commit}:${path}`])
  } catch (e) {
    if (/does not exist|exists on disk, but not in/.test(String(e.stderr ?? ''))) return null
    throw e
  }
}

export function depcruise(dir) {
  const args = [join(dir, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs'), 'packages', 'apps', '--config', 'tooling/dependency-cruiser.cjs', '--output-type', 'json']
  let out
  try {
    out = runTool(process.execPath, args, { cwd: dir, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch (e) {
    out = String(e.stdout ?? '')
  }
  return JSON.parse(out.slice(out.indexOf('{')))
}

export function nameStatus(root, from, to) {
  const parts = git(root, ['diff', '--name-status', '--no-renames', '-z', from, to]).split('\0').filter(Boolean)
  const out = []
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i][0], path: parts[i + 1] })
  return out
}

export function pnpm(args, dir) {
  const self = process.env.npm_execpath
  const opts = { cwd: dir, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }
  try {
    if (self && /pnpm/i.test(self)) return /\.[cm]?js$/.test(self) ? runTool(process.execPath, [self, ...args], opts) : runTool(self, args, opts)
    return runTool('pnpm', args, { ...opts, shell: process.platform === 'win32' })
  } catch (e) {
    throw new Error(`pnpm ${args.join(' ')} failed in ${dir}:\n${tail(`${e.stdout ?? ''}${e.stderr ?? ''}`)}`)
  }
}

export function canonical(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

export const INSTALLED_LOCK = 'node_modules/.pnpm/lock.yaml'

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

const FOLDER_LINK = process.platform === 'win32' ? 'junction' : 'dir'

export function mirrorModules(root, worktree, folders = nodeModulesDirs(root)) {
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
      return
    }
    if (st.isDirectory()) symlinkSync(target, path, FOLDER_LINK)
    else if (st.isFile()) copyFileSync(target, path)
  }
  const mirror = (src, dst) => {
    mkdirSync(dst, { recursive: true })
    for (const e of readdirSync(src, { withFileTypes: true })) {
      const s = join(src, e.name)
      const d = join(dst, e.name)
      const isLink = lstatSync(s).isSymbolicLink()
      if (!isLink && e.isDirectory() && e.name.startsWith('@')) {
        mirror(s, d)
        continue
      }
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
const RUN_PREFIX = 'cc-pre-pr-'
export const runDir = (id) => join(canonical(tmpdir()), `${RUN_PREFIX}${id}`)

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

export function installedHere(worktree) {
  const st = lstatSync(join(worktree, 'node_modules', '.pnpm'), { throwIfNoEntry: false })
  return Boolean(st?.isDirectory())
}

export function removeWorktree(wt, root) {
  const run = dirname(canonical(wt))
  if (!basename(run).startsWith(RUN_PREFIX) || dirname(run) !== canonical(tmpdir())) return `${wt}: not in one of pre-pr's own run folders (${runDir('<run id>')}), so it is not removed`
  try {
    unlinkLinks(wt)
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

export const GUARD_REFS = 'refs/centralu-pre-pr-guards'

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
    } catch {}
  }
}

export const removeGuardRefs = (root, runId) => deleteRefs(root, refsUnder(root, `${GUARD_REFS}/${runId}`))

const pidOf = (id) => Number(/^(?:board-)?(\d+)-\d+$/.exec(id)?.[1]) || null

export function sweepGuardRefs(root) {
  const byRun = Map.groupBy(refsUnder(root, GUARD_REFS), (ref) => ref.slice(GUARD_REFS.length + 1).split('/')[0])
  const gone = [...byRun.keys()].filter((id) => pidOf(id) && !alive(pidOf(id)) && !existsSync(runDir(id)))
  for (const id of gone) deleteRefs(root, byRun.get(id))
  return gone
}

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
  } catch {}
  return left
}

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