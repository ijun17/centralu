import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo, SessionInfo, ToolName } from '@cc/protocol'
import type { CreateSessionOpts, EventSink } from '../adapters/contract.js'
import { testHost } from '../test-host.js'
import { managerWorld, projectDirs, wtRow } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const TAKEN = /^This conversation is already open in the ".*" session — continue there$/
const TOOLS: ToolName[] = ['claude', 'codex']

describe('one conversation has one session (#3332)', () => {
  const folder = projectDirs()
  let world: ReturnType<typeof managerWorld>
  let project: ProjectInfo
  let deleted: string[]

  beforeEach(async () => {
    world = managerWorld()
    deleted = []
    for (const adapter of [world.adapter, world.codexAdapter]) {
      Object.assign(adapter, {
        deleteExternalConversation: async (id: string) => void deleted.push(id),
        readExternalHistory: async () => [{ role: 'user', text: 'said before' }, { role: 'assistant', text: 'answered before' }],
      })
    }
    project = await trustedProject(world.rpc, folder('cc-one-'))
  })

  const pulledBack = (over: Record<string, unknown> = {}) =>
    world.rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask', resumeExternalId: 'past', importHistory: true, ...over }) as Promise<SessionInfo>
  const answer = (p: Promise<SessionInfo>) => p.then(() => 'opened', (e: Error) => e.message)
  const sessions = () => world.mgr.table.listSessions()
  const steps = async (n: number) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  const saysItsIdLater = () => {
    const create = world.adapter.createSession.bind(world.adapter)
    world.adapter.createSession = async (opts: CreateSessionOpts, emit: EventSink) => Object.assign(await create(opts, emit), { externalId: null })
  }

  it.each(TOOLS)('of two pull-backs in %s one opens and the other is told where, however far apart', async (tool) => {
    for (let apart = 0; apart <= 80; apart++) {
      const answers = await Promise.all([answer(pulledBack({ tool })), steps(apart).then(() => answer(pulledBack({ tool })))])
      expect([apart, answers[0], sessions().length]).toEqual([apart, 'opened', 1])
      expect(answers[1]).toMatch(TAKEN)
      await world.rpc('agents.deleteSession', { sessionId: sessions()[0]!.id })
    }
  })

  it('a second one is refused while the first still makes its worktree', async () => {
    const worktree = { path: folder('cc-one-tree-'), branch: 'centralu/one' }
    let second = ''
    vi.spyOn(world.mgr.worktree.worktrees, 'createWorktree').mockImplementationOnce(async () => {
      second = await answer(pulledBack())
      return { worktree, setupProblems: [], base: { note: '' }, branchWasThere: false } as unknown as Awaited<ReturnType<typeof world.mgr.worktree.worktrees.createWorktree>>
    })
    const first = await pulledBack({ worktree: true })
    expect(second).toMatch(TAKEN)
    expect(sessions().map((s) => [s.id, s.name, s.autoNamed, s.worktree])).toEqual([[first.id, 'centralu/one', true, worktree]])
  })

  it('the same id in another tool is another conversation', async () => {
    for (const tool of TOOLS) expect(await answer(pulledBack({ tool }))).toBe('opened')
  })

  it.each<[string, (second: () => void) => void, Record<string, unknown>?]>([
    ['its worktree could not be made', (second) => void vi.spyOn(world.mgr.worktree.worktrees, 'createWorktree').mockImplementationOnce(async () => {
      second()
      throw new Error('no')
    }), { worktree: true }],
    ['the tool refused it', (second) => void vi.spyOn(world.adapter, 'createSession').mockImplementationOnce(async () => {
      second()
      throw new Error('no')
    })],
    ['it broke after its row was stored', (second) => {
      const create = world.adapter.createSession.bind(world.adapter)
      vi.spyOn(world.adapter, 'createSession').mockImplementationOnce((...args) => (second(), create(...args)))
      vi.spyOn(world.mgr.launches, 'rememberLaunchSettings').mockImplementationOnce(() => { throw new Error('no') })
    }],
  ])('a pull-back that failed because %s held the conversation until then, and leaves it free', async (_why, breaks, over) => {
    let second: Promise<string> | undefined
    breaks(() => {
      second = answer(pulledBack())
    })
    await expect(pulledBack(over)).rejects.toThrow('no')
    expect([await second, sessions().length, world.mgr.table.starting.size]).toEqual([expect.stringMatching(TAKEN), 0, 0])
    expect(await answer(pulledBack())).toBe('opened')
  })

  it('a pull-back always holds its conversation and brings its history, also asked for without it and before the tool has named it', async () => {
    saysItsIdLater()
    const entry = await pulledBack()
    await world.rpc('agents.deleteSession', { sessionId: entry.id, deleteExternal: true })
    const { id } = await pulledBack({ importHistory: undefined })
    const texts = ((await world.rpc('messages.load', { sessionId: id, limit: 10 })) as { payload: { text?: string } }[]).map((r) => r.payload.text)
    expect(texts).toEqual(['said before', 'answered before'])
    expect(sessions()).toMatchObject([{ externalId: 'past', importedFrom: 'past' }])

    expect((await world.mgr.archive.archived()).sessions.map((s) => s.conversationFile)).toEqual(['keep'])
    await world.mgr.archive.purgeSession(entry.id)
    expect(deleted).toEqual([])

    await world.mgr.processes.sleepSession(id)
    expect((await world.mgr.processes.resumeSession(id)).resumed).toBe(true)
    expect(world.adapter.lastOpts?.resumeExternalId).toBe('past')
  })

  it('a session whose tool went on under a new id still counts for the one it was pulled back from, and keeps its file', async () => {
    const entry = await pulledBack()
    await world.rpc('agents.deleteSession', { sessionId: entry.id, deleteExternal: true })
    const { id } = await pulledBack()
    world.adapter.last!.externalId = 'next'
    world.adapter.last!.emitDelta('on a new id')
    await world.mgr.processes.sleepSession(id)
    expect(sessions()).toMatchObject([{ externalId: 'next', importedFrom: 'past' }])

    for (const resumeExternalId of ['past', 'next']) expect(await answer(pulledBack({ resumeExternalId }))).toMatch(TAKEN)
    await world.mgr.archive.purgeSession(entry.id)
    expect(deleted).toEqual([])
  })

  describe('two that an older store holds on one', () => {
    const wake = async (id: string) => {
      const { resumed, lockedElsewhere } = await world.mgr.processes.resumeSession(id)
      return resumed ? 'woke' : lockedElsewhere ? 'held' : 'failed'
    }
    beforeEach(() => {
      world.store.sessions.upsertSession(wtRow('a', project.id, { externalId: null, importedFrom: 'past', worktree: null }))
      world.store.sessions.upsertSession(wtRow('b', project.id, { externalId: 'past', importedFrom: 'past', worktree: null }))
      world.mgr = testHost(world.store, world.adapters, () => {})
    })

    it('wake one at a time, also when asked at once, and each can be opened once the other sleeps', async () => {
      expect(await Promise.all(['a', 'b'].map(wake))).toEqual(['woke', 'held'])
      expect(await wake('b')).toBe('held')
      expect(world.adapter.lastOpts?.resumeExternalId).toBe('past')
      await world.mgr.processes.sleepSession('a')
      expect(await Promise.all(['b', 'a'].map(wake))).toEqual(['woke', 'held'])
      expect(world.adapter.lastOpts?.resumeExternalId).toBe('past')
    })

    it.each([['a', 'b'], ['b', 'a']])('keep the file for the other when %s is deleted, and the last takes it along', async (first, last) => {
      const gone = async (id: string) => {
        await world.mgr.archive.trash.trashSession(id, false, true)
        await world.mgr.archive.purgeSession(id)
      }
      expect(await Promise.all([first, last].map(wake))).toEqual(['woke', 'held'])
      await gone(first)
      expect([deleted, await wake(last)]).toEqual([[], 'woke'])
      await gone(last)
      expect(deleted).toEqual(['past'])
    })
  })
})
