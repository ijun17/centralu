import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo, SessionInfo, ToolName } from '@cc/protocol'
import { testHost } from '../test-host.js'
import { managerWorld, projectDirs, wtRow } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

type Kept = 'keep' | 'delete'

describe('archived sessions on one conversation (#3284)', () => {
  const folder = projectDirs()
  let world: ReturnType<typeof managerWorld>
  let project: ProjectInfo
  let deleted: string[]

  beforeEach(async () => {
    world = managerWorld()
    deleted = []
    for (const adapter of [world.adapter, world.codexAdapter]) Object.assign(adapter, { deleteExternalConversation: async (id: string) => void deleted.push(id) })
    project = await trustedProject(world.rpc, folder('cc-shared-'))
  })

  const pulledBack = (tool: ToolName = 'claude', at = project) =>
    world.rpc('agents.createSession', { projectId: at.id, cwd: at.path, tool, permissionPreset: 'ask', resumeExternalId: 'shared', importHistory: true }) as Promise<SessionInfo>
  const archive = ({ id }: SessionInfo, choice: Kept) => world.rpc('agents.deleteSession', { sessionId: id, deleteExternal: choice === 'delete' })
  const archived = async (choice: Kept, tool?: ToolName) => {
    const s = await pulledBack(tool)
    await archive(s, choice)
    return s.id
  }
  const stored = async (id: string, choice: Kept, over: Partial<SessionInfo> = {}) => {
    world.store.sessions.upsertSession(wtRow(id, project.id, { externalId: 'shared', worktree: null, ...over }))
    await world.store.trash.trashSession(id, { projectId: project.id, projectName: null, projectPath: project.path, removeExternal: choice === 'delete', removeWorktree: false })
    return id
  }
  const purge = (id: string) => world.mgr.archive.purgeSession(id)
  const says = async (...ids: string[]) => {
    const { sessions } = await world.mgr.archive.archived()
    return ids.map((id) => sessions.find((s) => s.id === id)?.conversationFile)
  }
  const restarted = () => (world.mgr = testHost(world.store, world.adapters, () => {}))

  const MIXED: [string, () => Promise<string[]>][] = [
    ['the first of which was to delete it', async () => [await archived('delete'), await archived('keep')]],
    ['the second of which was to delete it', async () => [await archived('keep'), await archived('delete')]],
    ['stored with both choices by an earlier version', async () => {
      const ids = [await stored('a', 'delete'), await stored('b', 'keep')]
      restarted()
      return ids
    }],
  ]
  describe.each(MIXED)('%s', (_which, both) => {
    it.each<[string, (ids: string[]) => Promise<unknown>]>([
      ['the first is deleted first', async ([first, second]) => { await purge(first!); await purge(second!) }],
      ['the second is deleted first', async ([first, second]) => { await purge(second!); await purge(first!) }],
      ['both are deleted at once', (ids) => Promise.all(ids.map(purge))],
      ['the archive is emptied', () => world.mgr.archive.trash.emptyTrash()],
    ])('leave the conversation, and say so, when %s', async (_how, remove) => {
      const ids = await both()
      expect(await says(...ids)).toEqual(['keep', 'keep'])
      await remove(ids)
      expect([deleted, await says(...ids)]).toEqual([[], [undefined, undefined]])
    })
  })

  it('that all were to delete it take it with the first', async () => {
    const [first, second] = [await archived('delete'), await archived('delete')]
    expect(await says(first, second)).toEqual(['remove', 'remove'])
    await purge(first)
    expect([deleted, await says(second)]).toEqual([['shared'], ['remove']])
  })

  it('keep it for a session of a deleted project too, also for one that only the store knew', async () => {
    const other = await trustedProject(world.rpc, folder('cc-shared-other-'))
    const first = await archived('delete')
    await pulledBack('claude', other)
    await world.rpc('projects.delete', { projectId: other.id })
    expect(await says(first)).toEqual(['keep'])

    const second = await stored('second', 'delete', { externalId: 'unknown' })
    world.store.sessions.upsertSession(wtRow('left', project.id, { externalId: 'unknown', worktree: null }))
    await world.rpc('projects.delete', { projectId: project.id })
    expect(await says(second, 'left')).toEqual(['keep', 'keep'])
  })

  it('are not turned to keep it by a pull-back that failed', async () => {
    const id = await archived('delete')
    const moved = vi.spyOn(world.store.trash, 'moveToTrash')
    vi.spyOn(world.mgr.launches, 'rememberLaunchSettings').mockImplementationOnce(() => { throw new Error('no answer') })
    await expect(pulledBack()).rejects.toThrow('no answer')
    expect(moved).toHaveBeenCalledTimes(1)
    expect(await says(id)).toEqual(['remove'])
    await purge(id)
    expect(deleted).toEqual(['shared'])
  })

  it('say that it stays while a session in the sidebar has it, as deleting them does, and that it goes once that one was archived to delete it', async () => {
    const [first, second] = [await archived('delete'), await archived('delete')]
    const open = await pulledBack()
    expect(await says(first)).toEqual(['keep'])
    await purge(first)
    expect(deleted).toEqual([])
    await archive(open, 'delete')
    expect(await says(second)).toEqual(['remove'])
  })

  it('do not say that it goes when the session that had it is archived to keep it while the list is read', async () => {
    const id = await archived('delete')
    const open = await pulledBack()
    vi.spyOn(world.mgr.worktree, 'worktreeRecoveryBytes').mockImplementationOnce(async () => {
      await archive(open, 'keep')
      return 0
    })
    expect(await says(id)).toEqual(['keep'])
    expect(await says(id, open.id)).toEqual(['keep', 'keep'])
  })

  it('say that it stays while a session is starting on it, as deleting them does', async () => {
    const id = await archived('delete')
    world.adapter.hangCreate = true
    const starting = pulledBack()
    await vi.waitFor(() => expect(world.adapter.resolveLate).not.toBeNull())
    world.mgr.table.starting.forEach((start) => expect(start.resumes).toBe('shared'))
    expect(await says(id)).toEqual(['keep'])
    await purge(id)
    expect(deleted).toEqual([])
    world.adapter.resolveLate!()
    await starting
  })

  it('are those of the same tool that name it as their own or as the one they were pulled back from', async () => {
    const ids = [
      await stored('same', 'delete'),
      await stored('source', 'delete', { externalId: null, importedFrom: 'source' }),
      await stored('keeper', 'keep', { importedFrom: 'source' }),
      await stored('other-tool', 'delete', { tool: 'codex' }),
      await stored('other-conversation', 'delete', { externalId: 'other' }),
      await stored('none', 'delete', { externalId: null }),
      await stored('none-too', 'keep', { externalId: null }),
    ]
    restarted()
    expect(await says(...ids)).toEqual(['keep', 'keep', 'keep', 'remove', 'remove', 'none', 'none'])
  })

  describe('pulled back while the archive deletes one of them (#3315)', () => {
    const REFUSED = 'This conversation is being deleted from the archive, so it cannot be opened'
    const tools = () => [world.adapter, world.codexAdapter]
    const open = () => world.mgr.table.listSessions().map((s) => s.externalId)
    const held = () => {
      let release = () => {}
      let fail = (_: Error) => {}
      const done = new Promise<void>((resolve, reject) => ([release, fail] = [resolve, reject]))
      let begun = () => {}
      const reached = new Promise<void>((resolve) => (begun = resolve))
      return { release, fail, reached, wait: () => (begun(), done) }
    }
    const heldDeletion = () => {
      const hold = held()
      for (const adapter of tools()) Object.assign(adapter, { deleteExternalConversation: (id: string) => hold.wait().then(() => void deleted.push(id)) })
      return hold
    }

    it.each<[string, () => ReturnType<typeof held>]>([
      ['before the archive has read what to delete', () => {
        const hold = held()
        Object.defineProperty(world.mgr.worktree, 'repaired', { configurable: true, get: hold.wait })
        return hold
      }],
      ['while the tool deletes it', heldDeletion],
      ['when the tool has deleted it and the entry is not gone yet', () => {
        const hold = held()
        const purgeRow = world.store.trash.purgeSession.bind(world.store.trash)
        vi.spyOn(world.store.trash, 'purgeSession').mockImplementation((id) => hold.wait().then(() => purgeRow(id)))
        return hold
      }],
    ])('is refused with the reason, %s', async (_when, holding) => {
      const id = await archived('delete')
      const hold = holding()
      const deleting = purge(id)
      await hold.reached
      await expect(pulledBack()).rejects.toThrow(REFUSED)
      expect([open(), world.mgr.table.starting.size]).toEqual([[], 0])
      hold.release()
      await deleting
      expect([deleted, await says(id)]).toEqual([['shared'], [undefined]])
    })

    it('is opened when the deletion failed, and stays when that is tried again', async () => {
      const id = await archived('delete')
      const hold = heldDeletion()
      const deleting = purge(id)
      await hold.reached
      await expect(pulledBack()).rejects.toThrow(REFUSED)
      hold.fail(new Error('EBUSY'))
      await expect(deleting).rejects.toThrow('EBUSY')
      await pulledBack()
      await purge(id)
      expect([deleted, open()]).toEqual([[], ['shared']])
    })

    it('is opened beside the deletion of another conversation, of the same one in another tool, and of an entry that keeps it', async () => {
      const others = [await stored('other', 'delete', { externalId: 'other' }), await stored('codex', 'delete', { tool: 'codex' }), await stored('keeps', 'keep')]
      const hold = heldDeletion()
      const kept = held()
      const purgeRow = world.store.trash.purgeSession.bind(world.store.trash)
      vi.spyOn(world.store.trash, 'purgeSession').mockImplementation((id) => kept.wait().then(() => purgeRow(id)))
      const deleting = others.map(purge)
      await Promise.all([hold.reached, kept.reached])
      await pulledBack()
      hold.release()
      kept.release()
      await Promise.all(deleting)
      expect([deleted.sort(), open()]).toEqual([['other', 'shared'], ['shared']])
    })

    it('never ends as a session without its conversation, whichever begins first and however far apart', async () => {
      const seen = new Set<string>()
      const steps = async (n: number) => { for (let i = 0; i < n; i++) await Promise.resolve() }
      for (const adapter of tools()) {
        const create = adapter.createSession.bind(adapter)
        adapter.createSession = async (opts, emit) => {
          if (opts.resumeExternalId && deleted.includes(opts.resumeExternalId)) throw new Error('the tool has no such conversation')
          return create(opts, emit)
        }
      }
      for (let apart = -60; apart <= 60; apart++) {
        deleted.length = 0
        const id = await archived('delete')
        const deleting = steps(Math.max(0, -apart)).then(() => purge(id))
        const pulling = steps(Math.max(0, apart)).then(() => pulledBack()).then((s) => s, (e: Error) => e.message)
        const [back] = await Promise.all([pulling, deleting])
        const outcome = typeof back === 'string' ? back : 'opened'
        seen.add(outcome)
        expect({ apart, outcome, deleted }).toEqual({ apart, outcome, deleted: outcome === 'opened' ? [] : ['shared'] })
        if (typeof back !== 'string') await archive(back, 'keep').then(() => purge(back.id))
      }
      expect([...seen]).toEqual(expect.arrayContaining(['opened', REFUSED]))
    })
  })
})
