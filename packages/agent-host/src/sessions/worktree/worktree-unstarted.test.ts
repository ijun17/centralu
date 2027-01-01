import { describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { realOs } from '../../os/real.js'
import { fixtureGit } from '../../temp-dir.test-helpers.js'
import { gitSilentOn, SILENT } from '../../dev-services/silent-git.test-helpers.js'
import { testHost } from '../../test-host.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { startingWorktreeKey } from '../session-facts.js'
import { adapter, project, repo, store, useWorktreeRepo, useWorktreeWorld, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

const { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } = realOs().files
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
    writeFileSync(join(repo, '.gitignore'), '.env\n*.local\nnode_modules/\nz-linked\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const path = await held()
    writeFileSync(join(path, '.env'), 'made by the setup command\n')
    for (let i = 0; i < 55; i++) writeFileSync(join(path, `${i}.local`), '')
    symlinkSync(join(repo, '.git'), join(path, 'z-linked'), 'junction')

    const said = await removedAtNextStart()

    expect([existsSync(path), git(repo, 'branch', '--format=%(refname:short)'), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual([false, 'main', []])
    expect(said).toMatch(/\(ignored files that go with it: \.env(, \d+\.local){49} and 7 more\)$/)
  })

  it('goes also when trust in its project was taken back', async () => {
    const path = await held()
    store.projects.setProjectTrusted(project.id, false)
    await removedAtNextStart()
    expect([existsSync(path), git(repo, 'branch', '--format=%(refname:short)')]).toEqual([false, 'main'])
  })

  it.each<[string, (path: string) => void]>([
    ['a changed file', (path) => writeFileSync(join(path, 'a.txt'), 'changed\n')],
    ['an untracked file', (path) => writeFileSync(join(path, 'new.txt'), 'new\n')],
    ['a commit of its own', (path) => git(path, 'commit', '-q', '--allow-empty', '-m', 'own')],
    ['a commit on no branch', (path) => (git(path, 'checkout', '-q', '--detach'), git(path, 'commit', '-q', '--allow-empty', '-m', 'own'))],
    ['another branch', (path) => git(path, 'checkout', '-qb', 'other')],
    ['a commit it went back from', (path) => (git(path, 'checkout', '-q', '--detach'), git(path, 'commit', '-q', '--allow-empty', '-m', 'own'), git(path, 'checkout', '-q', `centralu/${basename(path).slice(0, 8)}`))],
    ['a change git was told not to look at', (path) => (git(path, 'update-index', '--skip-worktree', 'a.txt'), writeFileSync(join(path, 'a.txt'), 'changed\n'))],
    ['a file at a path longer than git reads', (path) => {
      const deep = join(path, ...['a', 'b', 'c'].map((c) => c.repeat(90)))
      mkdirSync(deep, { recursive: true })
      writeFileSync(join(deep, 'new.txt'), 'new\n')
    }],
    ['a repository made in one of its folders', (path) => (mkdirSync(join(path, 'src', '.git'), { recursive: true }), writeFileSync(join(path, 'src', '.git', 'packed'), 'commits\n'))],
    ['a file in the folder of a submodule nobody filled', (path) => writeFileSync(join(path, 'sub', 'new.txt'), 'new\n')],
    ['what git cannot tell', (path) => (rmSync(join(path, '.git')), writeFileSync(join(path, '.git'), 'gitdir: elsewhere\n'))],
    ['files and no .git after its removal began', (path) => {
      beginRemoval(path)
      rmSync(join(path, '.git'))
    }],
    ['a file added after its removal began', (path) => {
      beginRemoval(path)
      writeFileSync(join(path, 'new.txt'), 'new\n')
    }],
    ['a file added after its removal took the file that kept it from being ignored', (path) => {
      beginRemoval(path)
      rmSync(join(path, 'src', '.gitignore'))
      writeFileSync(join(path, 'src', 'new.md'), 'new\n')
    }],
  ])('stays, named in the log, with %s', async (_what, change) => {
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, '.gitignore'), '*.md\n')
    writeFileSync(join(repo, 'src', '.gitignore'), '!*.md\n')
    git(repo, 'add', '.')
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${git(repo, 'rev-parse', 'HEAD')},sub`)
    git(repo, 'commit', '-qm', 'a submodule')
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

  it.each([
    ['its folder of ignored files', 0, true],
    ['.gitignore', 1, true],
    ['a.txt', 2, true],
    ['src', 3, true],
    ['what is left with .git', 4, true],
    ['nothing more', 5, false],
  ])('goes on being removed when %s could not be taken away', async (_what, nth, isRefused) => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n')
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'z.txt'), '')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const path = await held()
    mkdirSync(join(path, 'node_modules'))
    for (const f of ['a.js', 'b.js']) writeFileSync(join(path, 'node_modules', f), '')
    const rm = realOs().files.promises.rm
    let n = 0
    const spy = vi.spyOn(realOs().files.promises, 'rm').mockImplementation(async (target, o) => {
      if (n++ !== nth) return rm(target, o)
      const inside = join(String(target), existsSync(join(String(target), '.git')) ? '.git' : 'a.js')
      if (existsSync(inside)) rmSync(inside)
      throw new Error('EBUSY')
    })
    const said = await removedAtNextStart()
    spy.mockRestore()

    if (isRefused) await removedAtNextStart()

    expect([said.includes('EBUSY'), existsSync(path), git(repo, 'branch', '--list', 'centralu/*')]).toEqual([isRefused, false, ''])
  })

  it.each<[string, (path: string) => void]>([
    ['a file', (path) => writeFileSync(join(path, 'new.txt'), 'new\n')],
    ['a commit', (path) => git(path, 'commit', '-q', '--allow-empty', '-m', 'own')],
    ['a commit, and another branch,', (path) => (git(path, 'commit', '-q', '--allow-empty', '-m', 'own'), git(path, 'checkout', '-qb', 'other', 'main'))],
  ])('stays with %s added while its ignored files went, which the log named before', async (_what, add) => {
    writeFileSync(join(repo, '.gitignore'), '*.local\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const path = await held()
    writeFileSync(join(path, 'x.local'), '')
    const rm = realOs().files.promises.rm
    const spy = vi.spyOn(realOs().files.promises, 'rm').mockImplementationOnce((target, o) => (add(path), rm(target, o)))

    const said = await removedAtNextStart()
    spy.mockRestore()

    expect([existsSync(join(path, 'a.txt')), git(repo, 'branch', '--list', 'centralu/*') !== '']).toEqual([true, true])
    expect(said).toMatch(/ignored files that go with it: x\.local[^]*was not removed/)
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

  it('is tried again at the next start when git did not answer about its branch, which goes then (#3579)', async () => {
    const path = await held()
    const noted = [startingWorktreeKey(basename(path))]
    rmSync(path, { recursive: true })
    git(repo, 'worktree', 'prune')
    const silent = gitSilentOn(/^rev-parse .*refs\/heads\/centralu/)
    expect(await removedAtNextStart()).toContain(SILENT)
    silent.answersAgain()
    expect(store.settings.settingKeys(startingWorktreeKey(''))).toEqual(noted)

    await removedAtNextStart()

    expect([git(repo, 'branch', '--format=%(refname:short)'), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual(['main', []])
  })

  it.each([['its folder', ''], ['its .git', '.git']])('is forgotten when nothing of it is left and the repository is gone: %s (#3579)', async (_what, gone) => {
    const path = await held()
    rmSync(path, { recursive: true })
    rmSync(join(repo, gone), { recursive: true, force: true })

    expect([await removedAtNextStart(), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual(['', []])
  })

  it('is not looked for once the session is there', async () => {
    const s = (await start()) as { worktree: { path: string } }
    expect(store.settings.settingKeys(startingWorktreeKey(''))).toEqual([])
    await removedAtNextStart()
    expect(existsSync(s.worktree.path)).toBe(true)
  })
})
