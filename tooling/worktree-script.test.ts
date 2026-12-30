import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { removeTree, tempRoot } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { SLOW } from './test-timing.js'

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'worktree.mts')
const TSX = pathToFileURL(join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href
const dirs: string[] = []
const PNPM_THAT_INSTALLS_NOTHING = join(tempRoot('cc-worktree-pnpm-'), 'pnpm.cjs')
beforeAll(() => writeFileSync(PNPM_THAT_INSTALLS_NOTHING, ''))
afterAll(() => removeTree(dirname(PNPM_THAT_INSTALLS_NOTHING)))
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTree(d)
})

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const run = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, ['--import', TSX, SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, INIT_CWD: cwd, npm_execpath: PNPM_THAT_INSTALLS_NOTHING, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'false' },
  })

const junction = process.platform === 'win32' ? 'junction' : 'dir'

function deepFile(under: string): string {
  const folder = join(under, 'node_modules', ...Array.from({ length: 12 }, (_, i) => `package-with-a-long-name-${i}`))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'index.js'), '')
  return join(folder, 'index.js')
}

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

describe('pnpm worktree add', () => {
  it('checks out the commit as the checkout it is called from names it, not as the main one does, and says which (#3377)', () => {
    const { root, repo } = checkout()
    const wt = join(root, 'work')
    git(repo, 'worktree', 'add', '-q', '--detach', wt)
    const first = git(wt, 'rev-parse', 'HEAD').trim()
    git(wt, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', 'work')
    const second = git(wt, 'rev-parse', 'HEAD').trim()
    for (const [from, commit] of [['HEAD', second], ['HEAD~1', first], [null, second]] as const) {
      const made = join(root, `made-${from}`)
      const r = run(wt, 'add', made, ...(from ? [from] : []))
      expect(r.status, r.stderr).toBe(0)
      expect([git(made, 'rev-parse', 'HEAD').trim(), r.stdout]).toEqual([commit, expect.stringContaining(commit)])
    }
    expect(run(wt, 'add', join(root, 'none'), 'no-such').stderr).toContain('git did not add it')
    git(repo, 'remote', 'add', 'origin', repo)
    git(repo, 'fetch', '-q', 'origin')
    run(wt, 'add', join(root, 'made-branch'), 'origin/main', '--branch', 'mine')
    expect(git(join(root, 'made-branch'), 'rev-parse', '--abbrev-ref', '@{upstream}').trim()).toBe('origin/main')
  }, 60_000 * SLOW)
})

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
    expect(run(repo, 'remove', edited).stderr).toContain('nothing was changed:\n M .gitignore\n?? notes.txt')
  }, 60_000 * SLOW)

  it('takes away a worktree whose paths are longer than Windows allows by default, with no git setting written (#2915)', () => {
    const { root, repo } = checkout()
    const wt = join(root, 'review')
    git(repo, 'worktree', 'add', '-q', '--detach', wt)
    expect(deepFile(wt).length).toBeGreaterThan(300)
    const r = run(repo, 'remove', wt)
    expect(r.status, r.stderr).toBe(0)
    expect(existsSync(wt)).toBe(false)
    expect(git(repo, 'config', '--local', '--list')).not.toContain('longpaths')
  }, 60_000 * SLOW)

  it('takes away, when told it is a leftover, a folder git no longer lists, without following its links (#2915)', () => {
    const { repo } = checkout()
    const left = join(repo, '.scratch', 'review')
    deepFile(left)
    symlinkSync(join(repo, 'node_modules'), join(left, 'node_modules', 'linked'), junction)
    const refused = run(repo, 'remove', left)
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain(`is not a linked worktree of ${realpathSync.native(repo)}; if it is what a worktree's removal left behind, \`pnpm worktree remove ${left} --leftover\` removes it`)
    const r = run(repo, 'remove', left, '--leftover')
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('which git no longer listed as a worktree')
    expect(existsSync(left)).toBe(false)
    expect(existsSync(join(repo, 'node_modules', 'dep', 'index.js'))).toBe(true)
  }, 60_000 * SLOW)

  it('refuses as a leftover a link, a repository, a folder holding a worktree, files the checkout tracks, a folder of another repository and one a checkout does not hold, changing nothing (#2915)', () => {
    const { root, repo } = checkout()
    const wt = join(root, 'all', 'review')
    git(repo, 'worktree', 'add', '-q', '--detach', wt)
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'a.ts'), '')
    const victim = join(root, 'victim')
    mkdirSync(victim)
    writeFileSync(join(victim, '.gitignore'), 'kept\n')
    symlinkSync(victim, join(root, 'pointer'), junction)
    const other = join(root, 'other')
    mkdirSync(join(other, 'sub'), { recursive: true })
    writeFileSync(join(other, 'sub', '.gitignore'), '')
    git(other, 'init', '-q')
    git(other, 'add', '.')
    git(other, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'sub')
    mkdirSync(join(repo, 'notes'))
    writeFileSync(join(repo, 'notes', 'idea.md'), 'kept\n')
    git(repo, 'add', 'src')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'src')
    const cases: [string, string][] = [
      [repo, 'holds a repository or worktree of its own (.git); nothing was changed'],
      [join(root, 'all'), `holds ${realpathSync.native(wt)}, which is not a leftover; nothing was changed`],
      [join(repo, 'src'), `holds files ${realpathSync.native(repo)} tracks; nothing was changed`],
      [join(root, 'pointer'), 'is a link, not a folder; nothing was changed'],
      [join(repo, 'notes'), `holds idea.md, which a checkout of ${realpathSync.native(repo)} does not; nothing was changed`],
      [join(other, 'sub'), `is inside the repository ${realpathSync.native(other)}; nothing was changed`],
    ]
    for (const [target, why] of cases) {
      const r = run(repo, 'remove', target, '--leftover')
      expect(r.status, target).toBe(1)
      expect(r.stderr).toContain(why)
      expect(existsSync(target)).toBe(true)
    }
    expect([existsSync(join(repo, 'src', 'a.ts')), existsSync(join(victim, '.gitignore')), existsSync(join(repo, 'notes', 'idea.md')), existsSync(join(other, 'sub', '.gitignore'))]).toEqual([true, true, true, true])
  }, 60_000 * SLOW)
})
