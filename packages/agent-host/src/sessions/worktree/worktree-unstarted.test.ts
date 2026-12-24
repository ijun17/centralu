import { describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { realOs } from '../../os/real.js'
import { fixtureGit } from '../../temp-dir.test-helpers.js'
import { testHost } from '../../test-host.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { startingWorktreeKey } from '../session-facts.js'
import { adapter, project, repo, store, useWorktreeRepo, useWorktreeWorld, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

const { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } = realOs().files
const { basename, join } = realOs().paths.path
const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, args).trim()
const folders = () => (existsSync(join(wtRoot, project.id)) ? readdirSync(join(wtRoot, project.id)).map((f) => join(wtRoot, project.id, f)) : [])
const start = (worktreeBranch?: string) => wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, ...(worktreeBranch ? { worktreeBranch } : {}) })

async function held(worktreeBranch?: string): Promise<string> {
  adapter.hangCreate = true
  const before = folders()
  start(worktreeBranch).catch(() => {})
  await vi.waitFor(() => expect(adapter.resolveLate).not.toBeNull(), 20_000 * SLOW)
  adapter.resolveLate = null
  return folders().find((f) => !before.includes(f))!
}

function beginRemoval(path: string): void {
  const key = startingWorktreeKey(basename(path))
  store.settings.setAppSetting(key, JSON.stringify({ ...(JSON.parse(store.settings.appSetting(key)!) as object), removing: true }))
}

function nextHost() {
  const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
  next.merges.prLookup = async () => null
  return next
}

async function removedAtNextStart(): Promise<string> {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await nextHost().worktree.removeUnstarted()
    return log.mock.calls.map(String).filter((l) => l.startsWith('[worktree]')).join('\n')
  } finally {
    log.mockRestore()
  }
}

describe('the worktree of a start that its host did not live to finish', () => {
  useWorktreeRepo()

  it('goes at the next start with its branch, and says which ignored files went with it', async () => {
    writeFileSync(join(repo, '.gitignore'), '.env\n*.local\nnode_modules/\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const path = await held()
    writeFileSync(join(path, '.env'), 'made by the setup command\n')
    for (let i = 0; i < 55; i++) writeFileSync(join(path, `${i}.local`), '')

    const said = await removedAtNextStart()

    expect([existsSync(path), git(repo, 'branch', '--format=%(refname:short)'), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual([false, 'main', []])
    expect(said).toMatch(/\(ignored files that went with it: \.env(, \d+\.local){49} and 6 more\)$/)
  })

  it.each<[string, (path: string) => void]>([
    ['a changed file', (path) => writeFileSync(join(path, 'a.txt'), 'changed\n')],
    ['an untracked file', (path) => writeFileSync(join(path, 'new.txt'), 'new\n')],
    ['a commit of its own', (path) => git(path, 'commit', '-q', '--allow-empty', '-m', 'own')],
    ['a commit on no branch', (path) => (git(path, 'checkout', '-q', '--detach'), git(path, 'commit', '-q', '--allow-empty', '-m', 'own'))],
    ['another branch', (path) => git(path, 'checkout', '-qb', 'other')],
    ['a commit it went back from', (path) => (git(path, 'checkout', '-q', '--detach'), git(path, 'commit', '-q', '--allow-empty', '-m', 'own'), git(path, 'checkout', '-q', `centralu/${basename(path).slice(0, 8)}`))],
    ['a change git was told not to look at', (path) => (git(path, 'update-index', '--skip-worktree', 'a.txt'), writeFileSync(join(path, 'a.txt'), 'changed\n'))],
    ['what git cannot tell', (path) => (rmSync(join(path, '.git')), writeFileSync(join(path, '.git'), 'gitdir: elsewhere\n'))],
    ['files and no .git after its removal began', (path) => {
      beginRemoval(path)
      rmSync(join(path, '.git'))
    }],
    ['a file added after its removal began', (path) => {
      beginRemoval(path)
      writeFileSync(join(path, 'new.txt'), 'new\n')
    }],
  ])('stays, named in the log, with %s', async (_what, change) => {
    const path = await held()
    change(path)

    const said = await removedAtNextStart()

    expect([existsSync(join(path, 'a.txt')), git(repo, 'branch', '--list', 'centralu/*') !== '']).toEqual([true, true])
    expect(said).toContain(`kept the worktree of ${basename(path)}`)
  })

  it.each([
    ['its first files', (path: string) => rmSync(join(path, 'a.txt'))],
    ['all but its empty folder', (path: string) => (rmSync(join(path, 'a.txt')), rmSync(join(path, '.git')))],
    ['the whole folder', (path: string) => rmSync(path, { recursive: true })],
  ])('goes on being removed when a host ended after %s', async (_what, partly) => {
    const path = await held()
    beginRemoval(path)
    partly(path)

    await removedAtNextStart()

    expect([existsSync(path), git(repo, 'worktree', 'list').split('\n').length, git(repo, 'branch', '--list', 'centralu/*')]).toEqual([false, 1, ''])
  })

  it('goes on being removed wherever a file could not be taken away, a folder of ignored files too', async () => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n')
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'z.txt'), '')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const rm = realOs().files.promises.rm
    const refusedAt = async (nth: number) => {
      const path = await held()
      mkdirSync(join(path, 'node_modules'))
      for (const f of ['a.js', 'b.js']) writeFileSync(join(path, 'node_modules', f), '')
      let n = 0
      const spy = vi.spyOn(realOs().files.promises, 'rm').mockImplementation(async (target, o) => {
        if (n++ !== nth) return rm(target, o)
        const inside = join(String(target), existsSync(join(String(target), '.git')) ? '.git' : 'a.js')
        if (existsSync(inside)) rmSync(inside)
        throw new Error('EBUSY')
      })
      const said = await removedAtNextStart()
      spy.mockRestore()
      return { path, refused: said.includes('EBUSY') }
    }
    let refusals = 0
    for (let last = false; !last; refusals++) {
      const { path, refused } = await refusedAt(refusals)
      if (refused) await removedAtNextStart()
      expect([refusals, existsSync(path), git(repo, 'branch', '--list', 'centralu/*')]).toEqual([refusals, false, ''])
      last = !refused
    }
    expect(refusals).toBeGreaterThan(4)
  })

  it('leaves the branch that was there before it, and one made by somebody else meanwhile', async () => {
    git(repo, 'branch', 'theirs')
    const path = await held('theirs')
    const other = await held('feature')
    git(repo, 'worktree', 'remove', '--force', other)

    await removedAtNextStart()

    expect([existsSync(path), git(repo, 'branch', '--format=%(refname:short)').split('\n')]).toEqual([false, ['feature', 'main', 'theirs']])
  })

  it('is never that of a start the next host runs itself', async () => {
    await held()
    const next = nextHost()
    const path = await held()

    await next.worktree.removeUnstarted()

    expect(folders()).toEqual([path])
  })

  it('is that of the session when the host ended before it noted that the start was over', async () => {
    const path = await held()
    const noted = store.settings.appSetting(startingWorktreeKey(basename(path)))!
    adapter.hangCreate = false
    const s = (await start()) as { id: string; worktree: { path: string } }
    store.settings.setAppSetting(startingWorktreeKey(s.id), noted.replaceAll(basename(path).slice(0, 8), s.id.slice(0, 8)))

    await removedAtNextStart()

    expect([existsSync(s.worktree.path), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual([true, []])
  })

  it('is forgotten when the host ended before anything of it was made', async () => {
    const path = await held()
    const noted = store.settings.appSetting(startingWorktreeKey(basename(path)))!
    await removedAtNextStart()
    rmSync(join(wtRoot, project.id), { recursive: true, force: true })
    store.settings.setAppSetting(startingWorktreeKey(basename(path)), noted)

    expect([await removedAtNextStart(), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual(['', []])
  })

  it('is not looked for once the session is there', async () => {
    const s = (await start()) as { worktree: { path: string } }
    expect(store.settings.settingKeys(startingWorktreeKey(''))).toEqual([])
    await removedAtNextStart()
    expect(existsSync(s.worktree.path)).toBe(true)
  })
})
