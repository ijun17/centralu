import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo, TrashedSession } from '@cc/protocol'
import { HELD_WAITS_MS, PLACE_MOVE_WAITS_MS } from '../../os/held.js'
import { realOs } from '../../os/real.js'
import { processIn } from '../../process.test-helpers.js'
import { fixtureGit } from '../../temp-dir.test-helpers.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { adapter, create, project, repo, root, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

const { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } = realOs().files
const { join } = realOs().paths.path
const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, args).trim()
const commit = (cwd: string, name: string) => (writeFileSync(join(cwd, name), name), git(cwd, 'add', name), git(cwd, 'commit', '-q', '-m', name))

const archive = (s: SessionInfo, chosen = {}) => wtRpc('agents.deleteSession', { sessionId: s.id, ...chosen })
const status = (s: SessionInfo) => wtRpc('agents.worktreeStatus', { sessionId: s.id })
const purge = (s: SessionInfo) => wtRpc('trash.purge', { sessionId: s.id })
const entry = async (s: SessionInfo) => ((await wtRpc('trash.list', {})) as { sessions: TrashedSession[] }).sessions.find((x) => x.id === s.id)
const startIn = (cwd: string) => wtMgr.starts.createSession({ projectId: project.id, cwd, tool: 'claude' })
const unsaved = (s: SessionInfo) => writeFileSync(join(s.worktree!.path, 'a.txt'), 'not committed\n')
const helperIn = async (cwd: string) => {
  const helper = await startIn(cwd)
  wtMgr.sessionSettings.rename(helper.id, 'helper')
  return helper
}
const DELETED = { ok: true, folder: 'deleted' }
const stayed = (reason: string) => ({ ok: true, folder: 'stayed', reason })

describe('the worktree of a session that is archived (#3468)', () => {
  useWorktreeRepo()
  afterEach(() => vi.restoreAllMocks())

  it('goes at once when its box was ticked, uncommitted files and commits on no branch with it; its branch and its conversation stay', async () => {
    const s = await create(true)
    const { path, branch } = s.worktree!
    commit(path, 'on-branch.txt')
    git(path, 'switch', '-q', '--detach')
    commit(path, 'one.txt')
    unsaved(s)
    expect(await status(s)).toEqual({ path, branch, dirty: true, changedFiles: 1, commits: { count: 1, on: 'no_branch' } })

    expect(await archive(s, { worktree: 'delete' })).toEqual(DELETED)

    expect(existsSync(path)).toBe(false)
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(s.id)
    expect(git(repo, 'show', `${branch}:on-branch.txt`)).toBe('on-branch.txt')
    expect(await entry(s)).toMatchObject({ id: s.id, worktree: null })
    await vi.waitFor(() => expect(readdirSync(join(wtRoot, 'places'))).toEqual([]), 10_000 * SLOW)
  })

  it.each<[string, (s: SessionInfo) => void, string]>([
    ['uncommitted files', unsaved, 'it holds 1 uncommitted file'],
    ['commits on no branch', (s) => (git(s.worktree!.path, 'switch', '-q', '--detach'), commit(s.worktree!.path, 'one.txt'), commit(s.worktree!.path, 'two.txt')), 'it has 2 commits on no branch'],
  ])('with %s stays when nobody was asked, and when only an older hub ticked it, which showed no more than its own count', async (_what, change, reason) => {
    for (const chosen of [{}, { deleteWorktree: true }]) {
      const s = await create(true)
      change(s)
      expect(await archive(s, chosen)).toEqual(stayed(reason))
      expect(await entry(s)).toMatchObject({ worktree: { path: s.worktree!.path, branch: s.worktree!.branch, remove: false } })
    }
  })

  it('goes clean when nobody was asked, and stays clean when it was to be kept, by a person, an older hub or an agent', async () => {
    const [unasked, kept, older] = [await create(true), await create(true), await create(true)]
    expect(await archive(unasked)).toEqual(DELETED)
    expect(await archive(kept, { worktree: 'keep' })).toEqual({ ok: true })
    expect(await archive(older, { deleteWorktree: false })).toEqual({ ok: true })
    const rested = await create(true)
    adapter.handleOf(rested.id)?.finishTurn()
    expect(await wtRpc('agents.archiveIfAtRest', { sessionId: rested.id })).toEqual({ archived: true })
    expect([unasked, kept, older, rested].map((s) => existsSync(s.worktree!.path))).toEqual([false, true, true, true])
  })

  it('stays, ticked or not, while another session works in it, which is told in the dialog, and goes by the box of the last one', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    mkdirSync(join(path, 'sub'))
    const helper = await helperIn(join(path, 'sub'))
    unsaved(s)
    expect(await status(s)).toMatchObject({ stays: 'it is in use by “helper”' })
    expect(await archive(s, { worktree: 'delete' })).toEqual(stayed('it is in use by “helper”'))
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('not committed\n')

    expect(await status(helper)).toEqual({ path, branch: s.worktree!.branch, dirty: true, changedFiles: 1 })
    expect(await archive(helper, { worktree: 'delete' })).toEqual(DELETED)
    expect(existsSync(path)).toBe(false)
  })

  it('stays when the person added it as a project of its own, and names the project (#3277)', async () => {
    const s = await create(true)
    await wtRpc('projects.add', { path: s.worktree!.path })
    unsaved(s)
    expect(await archive(s, { worktree: 'delete' })).toEqual(stayed(`it is the project “${s.id}”`))
    expect(existsSync(s.worktree!.path)).toBe(true)
  })

  it('lets no session start in it until it is gone', async () => {
    const s = await create(true)
    const { deletion } = wtMgr.projects
    const move = deletion.moveAside.bind(deletion)
    const refused = vi.fn()
    vi.spyOn(deletion, 'moveAside').mockImplementationOnce(async (...a) => {
      await startIn(s.worktree!.path).catch((e: Error) => refused(e.message))
      return move(...a)
    })
    expect(await archive(s)).toEqual(DELETED)
    expect(refused).toHaveBeenCalledWith('The session worktree is being removed')
  })

  it.runIf(process.platform === 'win32')('stays whole on Windows while a process stands in a folder of it, says why, and goes from its archive entry once that ended', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    unsaved(s)
    const below = join(path, 'below')
    mkdirSync(below)
    const endIt = await processIn(below)
    const moves = vi.spyOn(realOs().files.promises, 'rename')
    const waits = new Set([...PLACE_MOVE_WAITS_MS, ...HELD_WAITS_MS])
    const setTimer = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((run, ms = 0) => setTimer(run, moves.mock.calls.length && waits.has(ms) ? 0 : ms))
    try {
      expect(await archive(s, { worktree: 'delete' })).toEqual(stayed('a program or an open file there still holds it'))
      expect(moves).toHaveBeenCalledTimes(PLACE_MOVE_WAITS_MS.length)
      expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('not committed\n')
      expect(git(path, 'status', '--porcelain')).toBe('M a.txt')
    } finally {
      await endIt()
    }
    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
    expect(existsSync(path)).toBe(false)
  }, 30_000 * SLOW)

  const submodule = (path: string, ignore: string) => {
    const lib = join(root, 'lib')
    mkdirSync(lib)
    git(lib, 'init', '-q', '-b', 'main')
    commit(lib, 'lib.txt')
    git(path, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib')
    git(path, 'config', '-f', '.gitmodules', 'submodule.lib.ignore', ignore)
    git(path, 'add', '.')
    git(path, 'commit', '-q', '-m', 'lib')
  }
  const ignoredAround = (pattern: string) => {
    git(root, 'init', '-q', '-b', 'main')
    writeFileSync(join(root, '.gitignore'), `${pattern}\n`)
    git(root, 'add', '-f', '.gitignore')
    git(root, 'commit', '-q', '-m', 'dotfiles')
  }
  it.each<[string, (path: string) => void]>([
    ['a commit in a submodule', (path) => (submodule(path, 'none'), commit(join(path, 'lib'), 'work.txt'), git(path, 'commit', '-qam', 'bump'))],
    ['an edit in a submodule git was told to ignore', (path) => (submodule(path, 'all'), writeFileSync(join(path, 'lib', 'lib.txt'), 'edited'))],
    ['an edit in a file git was told to skip', (path) => (git(path, 'update-index', '--skip-worktree', 'a.txt'), writeFileSync(join(path, 'a.txt'), 'edited'))],
    ['its .git file gone, inside a repository that ignores everything', (path) => {
      ignoredAround('*')
      writeFileSync(join(path, 'work.txt'), 'only here')
      rmSync(join(path, '.git'))
    }],
    ['its .git file gone, inside a repository that ignores files of that name', (path) => {
      ignoredAround('*.txt')
      rmSync(join(path, '.git'))
    }],
  ])('stays when nobody was asked with %s, which git status does not show, and the dialog says it could not be counted', async (_what, change) => {
    const s = await create(true)
    change(s.worktree!.path)
    expect(await status(s)).toMatchObject({ dirty: true, unknown: true })
    expect(await archive(s)).toEqual(stayed('it may hold uncommitted changes (they could not be read)'))
    expect(existsSync(join(s.worktree!.path, 'a.txt'))).toBe(true)
  })

  it('stays with a file its agent wrote while it was being stopped, which the dialog could not show', async () => {
    const s = await create(true)
    expect(await status(s)).toMatchObject({ dirty: false })
    const handle = adapter.handleOf(s.id) as unknown as { dispose(): Promise<void> }
    const dispose = handle.dispose.bind(handle)
    handle.dispose = async () => (writeFileSync(join(s.worktree!.path, 'last.txt'), 'the last edit'), dispose())
    expect(await archive(s, { deleteWorktree: true })).toEqual(stayed('it holds 1 uncommitted file'))
    expect(existsSync(join(s.worktree!.path, 'last.txt'))).toBe(true)
  })

  it('stays whole, and git still knows it, with a file saved after its losses were counted and before it was moved', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    const days = new Date(Date.now() - 3 * 86_400_000)
    utimesSync(join(git(path, 'rev-parse', '--absolute-git-dir'), 'gitdir'), days, days)
    const { deletion } = wtMgr.projects
    const move = deletion.moveAside.bind(deletion)
    vi.spyOn(deletion, 'moveAside').mockImplementationOnce(async (...a) => (writeFileSync(join(path, 'late.txt'), 'only here'), move(...a)))
    expect(await archive(s)).toEqual(stayed('it holds 1 uncommitted file'))
    expect(readFileSync(join(path, 'late.txt'), 'utf8')).toBe('only here')
    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('left aside by a removal cut off part way: a delete puts it back and names what no dialog showed, and the next one deletes it', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    await archive(s, { worktree: 'keep' })
    unsaved(s)
    mkdirSync(join(wtRoot, 'places'), { recursive: true })
    renameSync(path, join(wtRoot, 'places', `.aside-${s.id}`))
    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(stayed('it holds 1 uncommitted file'))
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('not committed\n')
    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
  })

  it('stays with its lock also when git fails to answer once: its repository is not gone', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    git(repo, 'worktree', 'lock', path)
    const { processes } = realOs()
    const run = processes.run.bind(processes)
    let failed = 0
    vi.spyOn(processes, 'run').mockImplementation(async (program, args, o) => {
      const fails = args.includes('worktree') && args.includes('list') && failed++ === 0
      return fails ? { ...(await run(program, ['--version'], o)), code: 128, stderr: Buffer.from('fatal: a passing failure') } : run(program, args, o)
    })
    expect(await archive(s)).toEqual(stayed(expect.stringContaining('is a locked worktree') as never))
    expect([failed > 0, existsSync(join(path, 'a.txt'))]).toEqual([true, true])
  })

  it.each(['', ', also when that recorded another path to it'])('stays, kept by its archived session, when a later start in it fails%s', async (otherPath) => {
    const s = await create(true)
    await archive(s, { worktree: 'keep' })
    if (otherPath) store.sessions.setSessionCwd(s.id, join(root, 'way', s.id))
    vi.spyOn(adapter, 'createSession').mockRejectedValueOnce(new Error('no login'))
    await expect(startIn(s.worktree!.path)).rejects.toThrow('no login')
    expect(existsSync(s.worktree!.path)).toBe(true)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['its project is deleted', () => wtRpc('projects.delete', { projectId: project.id })],
    ["its project's folder is gone", async () => renameSync(repo, join(root, 'moved'))],
  ])('goes from the archive entry also when %s and its .git file is gone', async (_what, leave) => {
    const s = await create(true)
    await archive(s, { worktree: 'keep' })
    rmSync(join(s.worktree!.path, '.git'))
    await leave()
    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
    expect(existsSync(s.worktree!.path)).toBe(false)
  })

  it('stays whole when git has it locked, and says so', async () => {
    const s = await create(true)
    git(repo, 'worktree', 'lock', s.worktree!.path)
    expect(await archive(s, { worktree: 'delete' })).toEqual(stayed(expect.stringContaining('is a locked worktree') as never))
    expect(existsSync(join(s.worktree!.path, 'a.txt'))).toBe(true)
  })

  it.each<[string, (path: string) => unknown, string]>([
    ['git has it locked', (path) => git(repo, 'worktree', 'lock', path), 'is a locked worktree; unlock it first'],
    ['another worktree is in it', (path) => git(repo, 'worktree', 'add', '-q', '-b', 'inner', join(path, 'inner')), 'which git lists as a checkout'],
    ['it is a repository of its own', (path) => (rmSync(join(path, '.git')), git(path, 'init', '-q')), 'is a repository of its own, not a worktree'],
  ])('is told to stay before anything is archived when %s, in the words that keep it, and deleting for good names no other way', async (_what, hold, why) => {
    const s = await create(true)
    const { path } = s.worktree!
    hold(path)
    const told = (await status(s)) as { stays?: string }
    expect(told.stays).toContain(why)
    expect(await archive(s, { worktree: 'delete' })).toEqual(stayed(told.stays!))
    await expect(purge(s)).rejects.toThrow(new RegExp(`was not deleted: .*${why}\\. The session stays in the session archive\\.$`))
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
  })

  it('is named with its files set aside by a removal that was cut off, when they cannot be moved back, and no way that does not work', async () => {
    const s = await create(true)
    await archive(s, { worktree: 'keep' })
    const aside = join(wtRoot, 'places', `.aside-${s.id}`)
    mkdirSync(join(wtRoot, 'places'), { recursive: true })
    renameSync(s.worktree!.path, aside)
    rmSync(join(wtRoot, project.id), { recursive: true })
    await expect(purge(s)).rejects.toThrow(/its files are at .*, as they could not be moved back\. The session stays in the session archive\.$/)
    expect(existsSync(join(aside, 'a.txt'))).toBe(true)
  })

  it('archived twice at once, both are told what became of the folder, whichever each asked for; deleting for good meanwhile goes after it', async () => {
    const [first, second] = [await create(true), await create(true)]
    expect(await Promise.all([archive(first), archive(first, { worktree: 'keep' })])).toEqual([DELETED, DELETED])
    unsaved(second)
    const lost = stayed('it holds 1 uncommitted file')
    expect(await Promise.all([archive(second), archive(second, { worktree: 'delete' })])).toEqual([lost, lost])
    expect(existsSync(second.worktree!.path)).toBe(true)

    const third = await create(true)
    const archiving = archive(third)
    await vi.waitFor(() => expect(wtMgr.worktree.worktrees.worktreeCleanup.has(third.id)).toBe(true), { interval: 1 })
    await Promise.all([archiving, purge(third)])
    expect([existsSync(third.worktree!.path), store.trash.isTrashed(third.id)]).toEqual([false, false])
  })

  it('goes from the archive entry also when its repository is gone, and its changes cannot be counted', async () => {
    const s = await create(true)
    await archive(s, { worktree: 'keep' })
    renameSync(repo, join(root, 'moved'))
    try {
      expect(await status(s)).toMatchObject({ dirty: true, unknown: true })
      await expect(purge(s)).rejects.toThrow('it may hold uncommitted changes (they could not be read)')
      expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
      expect(existsSync(s.worktree!.path)).toBe(false)
    } finally {
      renameSync(join(root, 'moved'), repo)
    }
  })

  it.each([['its repository there', false], ['its repository gone', true]])('goes with %s without what a link in it points to', async (_which, repositoryGone) => {
    const s = await create(true)
    const outside = join(root, 'outside')
    mkdirSync(join(outside, 'deep'), { recursive: true })
    writeFileSync(join(outside, 'deep', 'mine.txt'), 'mine')
    for (const name of ['node_modules', 'linked']) symlinkSync(outside, join(s.worktree!.path, name), 'junction')
    await archive(s, { worktree: 'keep' })
    if (repositoryGone) renameSync(repo, join(root, 'moved'))
    try {
      expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual(DELETED)
      await vi.waitFor(() => expect(readdirSync(join(wtRoot, 'places'))).toEqual([]), 10_000 * SLOW)
      expect([existsSync(s.worktree!.path), readFileSync(join(outside, 'deep', 'mine.txt'), 'utf8')]).toEqual([false, 'mine'])
    } finally {
      if (repositoryGone) renameSync(join(root, 'moved'), repo)
    }
  })

  it('is none of Centralu’s when its place is a link to a folder elsewhere: nothing is offered or deleted', async () => {
    const s = await create(true)
    const { path } = s.worktree!
    const elsewhere = join(root, 'elsewhere')
    renameSync(path, elsewhere)
    symlinkSync(elsewhere, path, 'junction')
    expect(await status(s)).toBeNull()
    expect(await archive(s, { worktree: 'delete' })).toEqual({ ok: true })
    expect(existsSync(join(elsewhere, 'a.txt'))).toBe(true)
  })

  it.each([[true], [false]])('goes with its deleted project unless something in it would be lost (still trusted: %s)', async (trusted) => {
    const [clean, dirty] = [await create(true), await create(true)]
    unsaved(dirty)
    await wtRpc('projects.setTrusted', { projectId: project.id, trusted })
    await wtRpc('projects.delete', { projectId: project.id })
    expect([clean, dirty].map((s) => existsSync(s.worktree!.path))).toEqual([false, true])
    expect(await entry(dirty)).toMatchObject({ worktree: { path: dirty.worktree!.path } })
    expect(await status(dirty)).toMatchObject({ dirty: true, changedFiles: 1 })
    await wtRpc('trash.deleteWorktree', { sessionId: dirty.id })
    expect(existsSync(dirty.worktree!.path)).toBe(false)
  })

  it('goes at once, its losses told before, also when trust in its project was taken back', async () => {
    const s = await create(true)
    unsaved(s)
    await wtRpc('projects.setTrusted', { projectId: project.id, trusted: false })
    expect(await status(s)).toMatchObject({ dirty: true, changedFiles: 1 })
    expect(await archive(s, { worktree: 'delete' })).toEqual(DELETED)
    expect([existsSync(s.worktree!.path), git(repo, 'worktree', 'list').split('\n').length]).toEqual([false, 1])
  })
})

describe('an entry deleted for good whose worktree stayed (#3468)', () => {
  useWorktreeRepo()

  it('takes a clean one with it, and refuses, naming the way, while something in it would be lost: the others go', async () => {
    const [clean, dirty, plain] = [await create(true), await create(true), await create(false)]
    unsaved(dirty)
    for (const s of [clean, dirty, plain]) await archive(s, { worktree: 'keep' })
    const { path } = dirty.worktree!

    await purge(clean)
    await expect(purge(dirty)).rejects.toThrow(`The worktree at ${path} was not deleted: it holds 1 uncommitted file. The session stays in the session archive, where “Delete worktree…” deletes the worktree with everything in it.`)
    await purge(plain)

    expect([clean, dirty].map((s) => existsSync(s.worktree!.path))).toEqual([false, true])
    expect([...store.trash.trashedIds()]).toEqual([dirty.id])
    await wtRpc('trash.deleteWorktree', { sessionId: dirty.id })
    await purge(dirty)
    expect(store.trash.trashedIds().size).toBe(0)
  })

  it('goes and leaves the worktree when a session works in it, and goes when the folder is already gone', async () => {
    const [shared, gone] = [await create(true), await create(true)]
    await helperIn(shared.worktree!.path)
    for (const s of [shared, gone]) await archive(s, { worktree: 'keep' })
    rmSync(gone.worktree!.path, { recursive: true, force: true })
    expect((await entry(shared))?.worktree).toBeNull()
    for (const s of [shared, gone]) await purge(s)
    expect([existsSync(shared.worktree!.path), store.trash.trashedIds().size]).toEqual([true, 0])
  })
})

describe('an agent that archives a session with a worktree (#3468)', () => {
  useWorktreeRepo()

  const childOf = async (parent: SessionInfo) => {
    const child = await wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', worktree: true, askedBy: parent.id })
    wtMgr.sessionSettings.rename(child.id, 'child')
    return child
  }
  const byAgent = (by: SessionInfo, s: SessionInfo, args = {}) => wtMgr.assistantSlot.runCentraluTool(by.id, 'sessions', { action: 'archive', args: { sessionId: s.id, ...args } })

  it('is told what would be lost before anything is archived, and its choice counts', async () => {
    const parent = await create(false)
    const [deleted, kept] = [await childOf(parent), await childOf(parent)]
    for (const s of [deleted, kept]) unsaved(s)

    const asked = await byAgent(parent, deleted)
    expect(asked).toMatchObject({ isError: true, text: expect.stringContaining('its worktree holds 1 uncommitted file') })
    expect(asked.text).toMatch(/worktree: ?"delete".*worktree: ?"keep"/s)
    expect(wtMgr.table.meta.has(deleted.id)).toBe(true)

    expect((await byAgent(parent, deleted, { worktree: 'delete' })).text).toContain('Its worktree is deleted.')
    expect((await byAgent(parent, kept, { worktree: 'keep' })).isError).toBeFalsy()
    expect([deleted, kept].map((s) => [wtMgr.table.meta.has(s.id), existsSync(s.worktree!.path)])).toEqual([[false, false], [false, true]])
  })

  it('is not asked about unsaved work in one that git has locked, as it stays', async () => {
    const parent = await create(false)
    const child = await childOf(parent)
    unsaved(child)
    git(repo, 'worktree', 'lock', child.worktree!.path)
    expect((await byAgent(parent, child)).text).toContain('is a locked worktree; unlock it first.')
    expect([wtMgr.table.meta.has(child.id), existsSync(child.worktree!.path)]).toEqual([false, true])
  })

  it('has a clean one deleted with the archive, keeps it when it says so, and is not asked for one another session works in', async () => {
    const parent = await create(false)
    const [clean, kept, shared] = [await childOf(parent), await childOf(parent), await childOf(parent)]
    await helperIn(shared.worktree!.path)
    unsaved(shared)
    expect((await byAgent(parent, clean)).text).toContain('Its worktree is deleted.')
    await byAgent(parent, kept, { worktree: 'keep' })
    expect((await byAgent(parent, shared)).text).toContain('Its worktree stayed: it is in use by “helper”.')
    expect([clean, kept, shared].map((s) => existsSync(s.worktree!.path))).toEqual([false, true, true])
  })
})
