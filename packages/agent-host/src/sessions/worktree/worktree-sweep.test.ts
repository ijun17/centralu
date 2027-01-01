import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { boundGit } from '../../dev-services/git-exec.js'
import { recordReads } from '../../dev-services/stored-rows.test-helpers.js'
import { realOs } from '../../os/real.js'
import { adapter, create, project, repo, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot } from './manager-worktree.test-helpers.js'

const { existsSync, mkdirSync, rmSync, symlinkSync } = realOs().files
const { basename, join } = realOs().paths.path

useWorktreeWorld()

describe('the sweep of leftover worktrees at a start (#3188)', () => {
  useWorktreeRepo()

  const leftover = () => {
    const path = join(wtRoot, project.id, randomUUID())
    mkdirSync(join(path, 'node_modules'), { recursive: true })
    return path
  }
  const startIn = (cwd: string) => wtMgr.starts.createSession({ projectId: project.id, cwd, tool: 'claude' })

  it('reads the store as often for many folders as for one, and takes them all', async () => {
    for (let i = 0; i < 3; i++) await create(false)
    const readsFor = async (count: number) => {
      const folders = Array.from({ length: count }, leftover)
      const { reads, stop } = recordReads(store)
      await wtMgr.worktree.sweepLeftovers().finally(stop)
      expect(folders.filter((f) => existsSync(f))).toEqual([])
      return reads.map((r) => r.sql)
    }
    const one = await readsFor(1)
    expect(one.filter((sql) => /FROM sessions\b/.test(sql))).toHaveLength(1)
    expect(await readsFor(5)).toEqual(one)
  })

  it('takes what a removal left also when trust in its project was taken back', async () => {
    const path = leftover()
    store.projects.setProjectTrusted(project.id, false)
    await wtMgr.worktree.sweepLeftovers()
    expect(existsSync(path)).toBe(false)
  })

  it('keeps a folder that a session begins to use before the sweep has read who uses what', async () => {
    const path = leftover()
    adapter.hangCreate = true
    const swept = wtMgr.worktree.sweepLeftovers()
    const started = startIn(path)
    await swept
    expect(existsSync(path)).toBe(true)
    await vi.waitFor(() => expect(adapter.resolveLate).not.toBeNull())
    adapter.resolveLate?.()
    await started
  })

  it('goes on past a folder git refuses to give up, and claims no folder that is still a checkout', async () => {
    const [listed, checkout] = ['00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001'].map((id) => join(wtRoot, project.id, id))
    for (const path of [listed!, checkout!]) await boundGit(repo).run(['worktree', 'add', '-q', '--detach', path])
    rmSync(join(listed!, '.git'))
    const last = leftover()
    const claimed = vi.spyOn(wtMgr.worktree.worktrees.worktreeCleanup, 'set')
    await wtMgr.worktree.sweepLeftovers()
    expect([listed!, checkout!, last].map((f) => existsSync(f))).toEqual([true, true, false])
    expect(claimed.mock.calls.map(([id]) => id)).not.toContain(basename(checkout!))
  })

  it('refuses a session in a folder it is about to remove, and lets it go once it is done', async () => {
    const path = leftover()
    const removing = wtMgr.worktree.worktrees.worktreeCleanup
    const claim = removing.set.bind(removing)
    const starts: Promise<unknown>[] = []
    vi.spyOn(removing, 'set').mockImplementationOnce((id, folder) => {
      claim(id, folder)
      starts.push(expect(startIn(join(path, 'node_modules'))).rejects.toThrow('The session worktree is being removed'))
      return removing
    })
    await wtMgr.worktree.sweepLeftovers()
    await Promise.all(starts)
    expect(starts).toHaveLength(1)
    expect(existsSync(path)).toBe(false)
    expect(removing.size).toBe(0)
  })

  it('holds a folder only while it is in question: one in use is let go before the first removal, the others as each is done', async () => {
    const [from, to] = [leftover(), leftover()]
    symlinkSync(to, join(from, 'link'), 'junction')
    const s = await create(false)
    store.sessions.setSessionCwd(s.id, join(from, 'link'))
    const going = [leftover(), leftover()]
    const held = wtMgr.worktree.worktrees.worktreeCleanup
    const seen: string[][] = []
    const said = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      if (String(line).startsWith('[worktree] removed')) seen.push([...held.keys()])
    })
    await wtMgr.worktree.sweepLeftovers().finally(() => said.mockRestore())
    expect(seen.map((ids) => ids.length)).toEqual([2, 1])
    expect(seen.flat().every((id) => going.some((f) => basename(f) === id))).toBe(true)
    expect(held.size).toBe(0)
  })

  it('lets every folder go when the sweep stops half way', async () => {
    leftover()
    leftover()
    const reading = vi.spyOn(realOs().files, 'existsSync').mockImplementation(() => {
      throw new Error('the disk went away')
    })
    await wtMgr.worktree.sweepLeftovers().finally(() => reading.mockRestore())
    expect(wtMgr.worktree.worktrees.worktreeCleanup.size).toBe(0)
  })

  it('keeps a folder that a session reaches through a link', async () => {
    const [from, to] = [leftover(), leftover()]
    symlinkSync(to, join(from, 'link'), 'junction')
    const s = await create(false)
    store.sessions.setSessionCwd(s.id, join(from, 'link'))
    await wtMgr.worktree.sweepLeftovers()
    expect([from, to].map((f) => existsSync(f))).toEqual([true, true])
  })
})
