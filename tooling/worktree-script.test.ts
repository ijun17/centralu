import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTree, tempRoot } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { SLOW } from './test-timing.js'

/*
 * `pnpm worktree remove` (#2607): a review worktree whose node_modules is a junction into the checkout's own (the way one
 * emptied a checkout's node_modules for two minutes) goes away and leaves the checkout's dependencies as they were.
 */
const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'worktree.mts')
const TSX = pathToFileURL(join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href
const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTree(d)
})

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
// INIT_CWD is the folder the script works from: under `pnpm exec vitest` it names this repository, never to be touched here
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, ['--import', TSX, SCRIPT, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, INIT_CWD: cwd } })

function checkout() {
  const root = tempRoot('cc-worktree-script-')
  dirs.push(root)
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'node_modules', 'dep'), { recursive: true })
  writeFileSync(join(repo, 'node_modules', 'dep', 'index.js'), 'module.exports = 1\n')
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'add', '.')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'init')
  return { root, repo }
}

describe('pnpm worktree remove', () => {
  it('takes a worktree away without following its junction into the checkout', () => {
    const { root, repo } = checkout()
    const wt = join(root, 'review')
    git(repo, 'worktree', 'add', '-q', '--detach', wt)
    symlinkSync(join(repo, 'node_modules'), join(wt, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    const r = run(repo, 'remove', wt)
    expect(r.status, r.stderr).toBe(0)
    expect(existsSync(wt)).toBe(false)
    expect(existsSync(join(repo, 'node_modules', 'dep', 'index.js'))).toBe(true)
    expect(git(repo, 'worktree', 'list')).not.toContain('review')
  }, 60_000 * SLOW)

  it('refuses a folder that is not a linked worktree, and the main checkout from inside a worktree too', () => {
    const { root, repo } = checkout()
    const other = join(root, 'other')
    mkdirSync(other)
    const wt = join(root, 'review')
    git(repo, 'worktree', 'add', '-q', '--detach', wt)
    const cases: [string, string][] = [[repo, other], [repo, repo], [wt, repo]]
    for (const [from, target] of cases) {
      const r = run(from, 'remove', target)
      expect(r.status, `${from} -> ${target}`).toBe(1)
      expect(r.stderr).toContain(`is not a linked worktree of ${realpathSync.native(repo)}`)
      expect(existsSync(target)).toBe(true)
    }
    expect(existsSync(join(repo, '.git'))).toBe(true)
    expect(existsSync(join(repo, 'node_modules', 'dep', 'index.js'))).toBe(true)
  }, 60_000 * SLOW)

  // What git would refuse is refused before anything changes: the worktree stays usable, its links too
  it('refuses a locked worktree, and one with changes git would lose, changing nothing', () => {
    const { root, repo } = checkout()
    const locked = join(root, 'locked')
    const edited = join(root, 'edited')
    for (const wt of [locked, edited]) {
      git(repo, 'worktree', 'add', '-q', '--detach', wt)
      symlinkSync(join(repo, 'node_modules'), join(wt, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    }
    git(repo, 'worktree', 'lock', locked)
    writeFileSync(join(edited, 'notes.txt'), 'not committed')
    writeFileSync(join(edited, '.gitignore'), 'node_modules\nmore\n')
    const cases: [string, string][] = [[locked, 'is locked'], [edited, 'has changes git would lose']]
    for (const [wt, why] of cases) {
      const r = run(repo, 'remove', wt)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain(why)
      expect(existsSync(join(wt, 'node_modules', 'dep', 'index.js')), wt).toBe(true)
    }
    expect(readFileSync(join(edited, 'notes.txt'), 'utf8')).toBe('not committed')
    // As git writes it: the first column is blank for a change not staged
    expect(run(repo, 'remove', edited).stderr).toContain('nothing was changed:\n M .gitignore\n?? notes.txt')
  }, 60_000 * SLOW)
})
