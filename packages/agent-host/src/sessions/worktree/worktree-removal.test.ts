import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { realOs } from '../../os/real.js'
import { fixtureGit } from '../../temp-dir.test-helpers.js'
import { testHost, type TestHost } from '../../test-host.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { adapter, create, project, repo, root, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

const { existsSync, mkdirSync, readFileSync, readdirSync, realpathNativeSync, rmSync, symlinkSync, writeFileSync } = realOs().files
const { join } = realOs().paths.path
const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, args).trim()

const startIn = (cwd: string, host: TestHost = wtMgr) => host.starts.createSession({ projectId: project.id, cwd, tool: 'claude' })
const onBranch = (worktreeBranch: string) => wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch }) as Promise<SessionInfo>
async function withConversation(remove: () => Promise<void>): Promise<SessionInfo> {
  Object.assign(adapter, { deleteExternalConversation: remove })
  const s = await create(true)
  wtMgr.table.writeSession(wtMgr.table.sessionOf(s.id), { externalId: 'conversation' })
  store.sessions.upsertSession(wtMgr.table.sessionOf(s.id))
  return s
}
const archive = (s: SessionInfo, chosen = {}) => wtRpc('agents.deleteSession', { sessionId: s.id, ...chosen })
const markedByAnEarlierBuild = async (s: SessionInfo, chosen = {}) => {
  const move = store.trash.moveToTrash.bind(store.trash)
  const marking = vi.spyOn(store.trash, 'moveToTrash').mockImplementationOnce((id, record) => move(id, { ...record, removeWorktree: true }))
  await archive(s, { worktree: 'keep', ...chosen })
  marking.mockRestore()
}
const purge = (s: SessionInfo) => wtRpc('trash.purge', { sessionId: s.id })
const madeFolder = () => join(wtRoot, project.id, readdirSync(join(wtRoot, project.id))[0]!)

async function helperIn(cwd: string): Promise<SessionInfo> {
  mkdirSync(cwd, { recursive: true })
  const helper = await startIn(cwd)
  wtMgr.sessionSettings.rename(helper.id, 'helper')
  writeFileSync(join(cwd, 'unsaved.txt'), 'only here\n')
  return helper
}

async function hanging(begin: () => Promise<unknown>): Promise<() => Promise<unknown>> {
  adapter.hangCreate = true
  adapter.resolveLate = null
  const begun = begin().catch((e: unknown) => e)
  await vi.waitFor(() => expect(adapter.resolveLate).not.toBeNull(), 20_000 * SLOW)
  adapter.hangCreate = false
  return () => (adapter.resolveLate!(), begun)
}

function atFirstDeletion(folder: () => string, run: (folder: string) => Promise<unknown>): () => number {
  const files = realOs().files.promises
  const { rm, rename } = files
  let ran = 0
  const first = async (target: unknown) => {
    if (ran > 0 || ![folder(), realpathNativeSync(folder())].some((at) => realOs().paths.inside(at, String(target)))) return
    ran++
    await run(folder())
  }
  vi.spyOn(files, 'rm').mockImplementation(async (target, o) => (await first(target), rm(target, o)))
  vi.spyOn(files, 'rename').mockImplementation(async (from, to) => (await first(from), rename(from, to)))
  return () => ran
}

describe('a removal of a worktree folder (#3206)', () => {
  useWorktreeRepo()
  afterEach(() => vi.restoreAllMocks())

  const linked = (path: string) => {
    const link = join(root, 'link')
    symlinkSync(path, link, 'junction')
    return link
  }
  it.each<[string, (path: string) => string]>([
    ['in it', (path) => path],
    ['in a folder below it', (path) => join(path, 'packages', 'one')],
    ['in it through a link', linked],
  ])('leaves the folder while another session works %s, and it goes with that session', async (_where, folderOf) => {
    const forgotten = vi.fn(async () => {})
    const s = await withConversation(forgotten)
    const path = s.worktree!.path
    const at = folderOf(path)
    const helper = await helperIn(at)
    await markedByAnEarlierBuild(s, { deleteExternal: true })

    await purge(s)

    expect(readFileSync(join(at, 'unsaved.txt'), 'utf8')).toBe('only here\n')
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('hello\n')
    expect([store.trash.isTrashed(s.id), forgotten.mock.calls.length]).toEqual([false, 1])

    expect(await archive(helper, { worktree: 'delete' })).toEqual({ ok: true, folder: 'deleted' })
    expect(existsSync(path)).toBe(false)
  })

  it('leaves the folder while a session is still starting in it', async () => {
    const s = await create(true)
    const path = s.worktree!.path
    const answer = await hanging(() => startIn(path))
    await markedByAnEarlierBuild(s)

    await purge(s)
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    await answer()
  })

  it('to free its branch is refused while a session is still starting in it', async () => {
    const s = await onBranch('taken')
    const answer = await hanging(() => startIn(s.worktree!.path))
    await archive(s, { worktree: 'keep' })

    await expect(onBranch('taken')).rejects.toThrow('which has "New session" working in it. Nothing was removed: start on another branch.')
    expect(existsSync(join(s.worktree!.path, 'a.txt'))).toBe(true)
    await answer()
  })

  it('names every session in it', async () => {
    const s = await create(true)
    for (const name of ['one', 'two']) wtMgr.sessionSettings.rename((await startIn(s.worktree!.path)).id, name)
    await markedByAnEarlierBuild(s)

    expect(await wtRpc('trash.deleteWorktree', { sessionId: s.id })).toEqual({ ok: true, folder: 'stayed', reason: '“one”, “two” work in it' })
  })

  const removals: [string, () => Promise<{ folder: () => string; remove: () => Promise<unknown>; host?: TestHost }>][] = [
    ['to free its branch', async () => {
      const s = await onBranch('taken')
      await archive(s, { worktree: 'keep' })
      return { folder: () => s.worktree!.path, remove: () => onBranch('taken') }
    }],
    ['of a session that never started', async () => {
      await hanging(() => create(true))
      const path = madeFolder()
      const host = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
      host.merges.prLookup = async () => null
      return { folder: () => path, remove: () => host.worktree.removeUnstarted(), host }
    }],
    ['of a start that failed', async () => {
      vi.spyOn(adapter, 'createSession').mockRejectedValueOnce(new Error('no login'))
      return { folder: madeFolder, remove: () => create(true).catch(() => {}) }
    }],
  ]
  it.each(removals)('%s lets no session start in it until it is done', async (_which, prepare) => {
    const { folder, remove, host } = await prepare()
    let was = ''
    const ran = atFirstDeletion(folder, async (path) => {
      was = path
      await expect(startIn(path, host)).rejects.toThrow('The session worktree is being removed')
    })

    await remove()

    expect([ran(), existsSync(was), (host ?? wtMgr).worktree.worktrees.worktreeCleanup.size]).toEqual([1, false, 0])
  })

  it('that fails lets the folder go again', async () => {
    const s = await create(true)
    await markedByAnEarlierBuild(s)
    git(repo, 'worktree', 'lock', s.worktree!.path)

    await expect(purge(s)).rejects.toThrow(/locked/)

    await expect(startIn(s.worktree!.path)).resolves.toMatchObject({ projectId: project.id })
  })

  it('that fails leaves the conversation too, and both go once the cause is fixed (#3276)', async () => {
    const forgotten = vi.fn(async () => {})
    const s = await withConversation(forgotten)
    await markedByAnEarlierBuild(s, { deleteExternal: true })
    git(repo, 'worktree', 'lock', s.worktree!.path)

    await expect(purge(s)).rejects.toThrow(/locked/)
    expect(forgotten).not.toHaveBeenCalled()

    git(repo, 'worktree', 'unlock', s.worktree!.path)
    await purge(s)
    expect([existsSync(s.worktree!.path), store.trash.isTrashed(s.id), forgotten.mock.calls.length]).toEqual([false, false, 1])
  })

  it('is not in the way of the entry when only the conversation could not go: a second try finishes it (#3276)', async () => {
    const forgotten = vi.fn(async () => {}).mockRejectedValueOnce(new Error('the tool does not answer'))
    const s = await withConversation(forgotten)
    await markedByAnEarlierBuild(s, { deleteExternal: true })

    await expect(purge(s)).rejects.toThrow('the tool does not answer')
    expect([existsSync(s.worktree!.path), await wtRpc('trash.list', {})]).toMatchObject([false, { sessions: [{ id: s.id, worktree: null, conversationFile: 'remove' }] }])

    await purge(s)
    expect(store.trash.isTrashed(s.id)).toBe(false)
  })

  it('leaves the conversation to a session that is starting on it (#3276)', async () => {
    const forgotten = vi.fn(async () => {})
    const s = await withConversation(forgotten)
    await markedByAnEarlierBuild(s, { deleteExternal: true })
    const answer = await hanging(() => wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', resumeExternalId: 'conversation' }))

    await purge(s)

    expect([existsSync(s.worktree!.path), forgotten.mock.calls.length]).toEqual([false, 0])
    await answer()
  })

  it('leaves the conversation to a session archived to keep it while the folder is being removed (#3284)', async () => {
    const forgotten = vi.fn(async () => {})
    const s = await withConversation(forgotten)
    await markedByAnEarlierBuild(s, { deleteExternal: true })
    const pulledBack = await wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', resumeExternalId: 'conversation' })
    const ran = atFirstDeletion(() => s.worktree!.path, () => archive(pulledBack))

    await purge(s)

    expect([ran(), existsSync(s.worktree!.path), forgotten.mock.calls.length]).toEqual([1, false, 0])
  })

  it('is refused while another removal holds the folder, and says so', async () => {
    const s = await create(true)
    await markedByAnEarlierBuild(s)
    const held = wtMgr.worktree.worktrees.worktreeCleanup
    held.set('another', realpathNativeSync(s.worktree!.path))

    await expect(purge(s)).rejects.toThrow(`The worktree at ${s.worktree!.path} was not deleted: it is being removed right now. The session stays in the session archive, where “Delete worktree…” deletes the worktree with everything in it.`)

    expect([...held.keys()]).toEqual(['another'])
    expect(existsSync(join(s.worktree!.path, 'a.txt'))).toBe(true)
  })

  it('asks nobody when the folder is already gone', async () => {
    const s = await create(true)
    await helperIn(s.worktree!.path)
    await markedByAnEarlierBuild(s)
    rmSync(s.worktree!.path, { recursive: true, force: true })

    await purge(s)

    expect(store.trash.isTrashed(s.id)).toBe(false)
  })

  it('of a start that failed is given up, and named, while another session works in it', async () => {
    let fail = (_e: Error) => {}
    vi.spyOn(adapter, 'createSession').mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    const starting = create(true).catch((e: unknown) => e)
    await vi.waitFor(() => expect(adapter.createSession).toHaveBeenCalled(), 20_000 * SLOW)
    const path = madeFolder()
    await helperIn(path)
    fail(new Error('no login'))

    expect(await starting).toMatchObject({ data: { step: 'start', cause: 'no login', left: [{ what: 'worktree', name: path, cause: 'it has "helper" working in it' }] } })
    expect(readFileSync(join(path, 'unsaved.txt'), 'utf8')).toBe('only here\n')
    expect(git(path, 'status', '--porcelain')).toBe('?? unsaved.txt')
  })

  it('of a start that never answered in time still goes, once its process is closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      const answer = await hanging(() => create(true))
      const path = madeFolder()
      await vi.advanceTimersByTimeAsync(150_100)
      expect(existsSync(path)).toBe(true)
      expect(await answer()).toMatchObject({ data: { step: 'start', left: [] } })
      await vi.waitFor(() => expect(wtMgr.table.starting.size).toBe(0), 20_000 * SLOW)
      expect(existsSync(path)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
