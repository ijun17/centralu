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

const { existsSync, readdirSync, rmSync, writeFileSync } = realOs().files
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
    writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules/\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'ignores')
    const path = await held()
    writeFileSync(join(path, '.env'), 'made by the setup command\n')

    const said = await removedAtNextStart()

    expect([existsSync(path), git(repo, 'branch', '--format=%(refname:short)'), store.settings.settingKeys(startingWorktreeKey(''))]).toEqual([false, 'main', []])
    expect(said).toContain('(ignored files that went with it: .env)')
  })

  it.each<[string, (path: string) => void]>([
    ['a changed file', (path) => writeFileSync(join(path, 'a.txt'), 'changed\n')],
    ['an untracked file', (path) => writeFileSync(join(path, 'new.txt'), 'new\n')],
    ['a commit of its own', (path) => git(path, 'commit', '-q', '--allow-empty', '-m', 'own')],
    ['a commit on no branch', (path) => (git(path, 'checkout', '-q', '--detach'), git(path, 'commit', '-q', '--allow-empty', '-m', 'own'))],
    ['what git cannot tell', (path) => (rmSync(join(path, '.git')), writeFileSync(join(path, '.git'), 'gitdir: elsewhere\n'))],
    ['a file added after its removal began', (path) => {
      const key = startingWorktreeKey(basename(path))
      store.settings.setAppSetting(key, JSON.stringify({ ...(JSON.parse(store.settings.appSetting(key)!) as object), removing: true }))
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
    ['what tied it to git', (path: string) => (rmSync(join(path, '.git')), writeFileSync(join(path, 'left.txt'), ''))],
    ['the whole folder', (path: string) => rmSync(path, { recursive: true })],
  ])('goes on being removed when a host ended after %s', async (_what, partly) => {
    const path = await held()
    const key = startingWorktreeKey(basename(path))
    store.settings.setAppSetting(key, JSON.stringify({ ...(JSON.parse(store.settings.appSetting(key)!) as object), removing: true }))
    partly(path)

    await removedAtNextStart()

    expect([existsSync(path), git(repo, 'worktree', 'list').split('\n').length, git(repo, 'branch', '--list', 'centralu/*')]).toEqual([false, 1, ''])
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

  it('is not looked for once the session is there', async () => {
    const s = (await start()) as { worktree: { path: string } }
    expect(store.settings.settingKeys(startingWorktreeKey(''))).toEqual([])
    await removedAtNextStart()
    expect(existsSync(s.worktree.path)).toBe(true)
  })
})
