import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import { folderMissing } from '../dev-services/path-guard.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { FakeHandle } from './manager.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { LATE_PROCESSES_MS } from './host-tenure.js'
import { trustedProject } from './trusted-project.test-helpers.js'

vi.mock('../dev-services/path-guard.js', async (original) => {
  const actual = await original<typeof import('../dev-services/path-guard.js')>()
  return { ...actual, folderMissing: vi.fn(actual.folderMissing) }
})

const root = tempRoot('cc-bring-up-')
afterAll(() => removeTree(root))
afterEach(() => {
  vi.useRealTimers()
})

async function world() {
  const w = managerWorld()
  const project = await trustedProject(w.rpc, root)
  const start = (more: object = {}) => w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', ...more })
  const asleep = async () => {
    const { id } = await start()
    await w.mgr.processes.sleepSession(id)
    w.events.length = 0
    return id
  }
  const nextHandle = (change: (h: FakeHandle) => object) => {
    const create = w.adapter.createSession.bind(w.adapter)
    vi.spyOn(w.adapter, 'createSession').mockImplementationOnce(async (opts, emit) => {
      const h = await create(opts, emit)
      return Object.assign(h, change(h))
    })
  }
  const nextStepFails = () =>
    void vi.spyOn(w.mgr.launches, 'rememberLaunchSettings').mockImplementationOnce(() => {
      throw new Error('the disk is full')
    })
  const appLink = () => {
    const close = vi.fn()
    vi.spyOn(w.mgr.apps, 'appsFor').mockReturnValue({ servers: () => [], close } as never)
    return close
  }
  const discardOnceEnded = (process: () => FakeHandle | null) => {
    const worktree = { path: root, branch: 'cc/new' } as never
    vi.spyOn(w.mgr.worktree.worktrees, 'createWorktree').mockResolvedValue({ worktree, setupProblems: [], base: { note: '' } as never, branchWasThere: false })
    return vi.spyOn(w.mgr.worktree.worktrees, 'discardNewWorktree').mockImplementation(async () => {
      expect(process()?.disposed).toBe(true)
      return []
    })
  }
  const nothingOf = (stored: string[] = []) => {
    expect(w.mgr.table.listSessions()).toEqual([])
    expect([...w.mgr.table.starting.keys(), ...w.mgr.table.handles.keys(), ...w.mgr.processes.running.keys()]).toEqual([])
    expect(w.store.sessions.listSessions().map((s) => s.id)).toEqual(stored)
    expect([...w.store.trash.trashedIds()]).toEqual([])
  }
  const wake = (id: string) => w.mgr.processes.resumeSession(id)
  const hung = async () => {
    await vi.waitFor(() => expect(w.adapter.resolveLate).not.toBeNull())
  }
  const live = (id: string) => [w.mgr.table.isLive(id), w.mgr.processes.running.has(id)]
  const trust = (trusted: boolean) => void w.mgr.projects.registry.setProjectTrusted(project.id, trusted)
  const trustAsItStarts = (...changes: boolean[]) =>
    nextHandle(() => {
      changes.forEach(trust)
      return {}
    })
  return { ...w, start, asleep, nextStepFails, nextHandle, appLink, discardOnceEnded, nothingOf, wake, hung, live, trust, trustAsItStarts }
}

describe('a new session that does not come up leaves nothing', () => {
  it('when its tool never answers, it fails after 150 seconds, and a process that comes later is stopped', async () => {
    const w = await world()
    const close = w.appLink()
    vi.useFakeTimers()
    w.adapter.hangCreate = true
    const created = w.start()
    const failed = expect(created).rejects.toMatchObject({
      message: 'Could not start claude session: Starting claude did not finish within 150 seconds',
      code: 'internal',
      data: { step: 'start', left: [] },
    })
    await w.hung()
    await vi.advanceTimersByTimeAsync(149_900)
    expect(w.mgr.table.starting.size).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    await failed
    expect([...w.mgr.table.starting.values()]).toMatchObject([{ cwd: root, row: null }])
    expect(close).toHaveBeenCalled()
    w.events.length = 0
    w.adapter.resolveLate!()
    await vi.advanceTimersByTimeAsync(1)
    w.nothingOf()
    expect(w.adapter.lateHandle!.disposed).toBe(true)
    w.adapter.lateHandle!.emitDelta('too late')
    expect(w.events).toEqual([])
  })

  it('when its tool answers too late, its worktree goes once the process in it has ended, and neither its cost nor what it opened with is kept', async () => {
    const w = await world()
    const discarded = w.discardOnceEnded(() => w.adapter.lateHandle)
    vi.useFakeTimers()
    w.adapter.hangCreate = true
    const failed = expect(w.start({ worktree: true })).rejects.toMatchObject({ data: { step: 'start', left: [] } })
    await w.hung()
    await vi.advanceTimersByTimeAsync(150_100)
    await failed
    expect(discarded).not.toHaveBeenCalled()
    w.adapter.lastOpts!.runningCost!.keep(1)
    expect(w.store.settings.appSetting(`running_cost:${w.adapter.lastOpts!.sessionId}`)).toBeNull()
    w.adapter.lastOpts!.openedWith!.keep({ conversation: 'late', model: 'm', effort: null })
    expect(w.store.settings.appSetting(`opened_with:${w.adapter.lastOpts!.sessionId}`)).toBeNull()
    w.adapter.resolveLate!()
    await vi.advanceTimersByTimeAsync(1)
    expect(discarded).toHaveBeenCalledTimes(1)
  })

  it('when the host ends meanwhile, which waits until its process is closed and its worktree is gone', async () => {
    const w = await world()
    const discarded = w.discardOnceEnded(() => w.adapter.lateHandle)
    w.adapter.hangCreate = true
    const failed = expect(w.start({ worktree: true })).rejects.toMatchObject({ code: 'refused', data: { reason: 'quitting', left: [] } })
    await eventually(() => w.adapter.resolveLate !== null)
    const leaving = w.mgr.tenure.disposeAll()
    w.adapter.resolveLate!()
    await leaving
    expect(discarded).toHaveBeenCalledTimes(1)
    await failed
    w.nothingOf()
  })

  it('when the host ends before its process starts, none starts, and its worktree goes first', async () => {
    const w = await world()
    const discarded = vi.spyOn(w.mgr.worktree.worktrees, 'discardNewWorktree').mockResolvedValue([])
    const process = vi.spyOn(w.adapter, 'createSession')
    let made = () => {}
    const making = vi.spyOn(w.mgr.worktree.worktrees, 'createWorktree').mockImplementation(async () => {
      await new Promise<void>((r) => (made = r))
      return { worktree: { path: root, branch: 'cc/new' }, setupProblems: [], base: { note: '' } as never, branchWasThere: false }
    })
    const refused = { code: 'refused', data: { reason: 'quitting', left: [] } }
    const failed = expect(w.start({ worktree: true })).rejects.toMatchObject(refused)
    const leaving = w.mgr.tenure.disposeAll()
    const late = expect(w.start({ worktree: true })).rejects.toMatchObject(refused)
    await vi.waitFor(() => expect(making).toHaveBeenCalled())
    made()
    await leaving
    expect([making, process, discarded].map((f) => f.mock.calls.length)).toEqual([1, 0, 1])
    await Promise.all([failed, late])
    w.nothingOf()
  })

  it('when the check of its tool throws', async () => {
    const w = await world()
    vi.spyOn(w.mgr.toolRegistry, 'readyToStart').mockRejectedValueOnce(new Error('the version could not be read'))
    await expect(w.start()).rejects.toThrow('Could not start claude session: the version could not be read')
    w.nothingOf()
  })

  it('when a step after its process is up throws, the process is stopped and its row goes', async () => {
    const w = await world()
    const close = w.appLink()
    w.nextStepFails()
    w.events.length = 0
    await expect(w.start()).rejects.toThrow('Could not start claude session: the disk is full')
    expect(w.adapter.last!.disposed).toBe(true)
    expect(close).toHaveBeenCalled()
    w.nothingOf()
    expect(w.events).toEqual([])
    expect(w.store.settings.appSetting(`launch_settings:${w.adapter.last!.sessionId}`)).toBeNull()
  })
})

describe('a process that did not answer in 150 seconds is still waited for', () => {
  type World = Awaited<ReturnType<typeof world>>
  const starts: [string, (w: World) => Promise<() => Promise<unknown>>, number][] = [
    ['a new session', async (w) => () => w.start({ worktree: true }), 1],
    ['a wake', async (w) => ((id) => () => w.wake(id))(await w.asleep()), 0],
  ]
  const late = async (prepare: (w: World) => Promise<() => Promise<unknown>>) => {
    const w = await world()
    const discarded = w.discardOnceEnded(() => w.adapter.lateHandle)
    const begin = await prepare(w)
    vi.useFakeTimers()
    w.adapter.hangCreate = true
    const begun = begin().catch(() => {})
    await w.hung()
    await vi.advanceTimersByTimeAsync(150_100)
    await begun
    return { ...w, discarded }
  }
  const ends = (w: World) => {
    let ended = false
    const leaving = w.mgr.tenure.disposeAll().then(() => (ended = true))
    return { leaving, ended: () => ended }
  }

  it.each(starts)('by a host that ends: the process of %s is closed, and its worktree is gone, first', async (_, prepare, worktrees) => {
    const w = await late(prepare)
    const host = ends(w)
    await vi.advanceTimersByTimeAsync(LATE_PROCESSES_MS - 1)
    expect(host.ended()).toBe(false)
    w.adapter.resolveLate!()
    await host.leaving
    expect(w.adapter.lateHandle!.disposed).toBe(true)
    expect(w.discarded).toHaveBeenCalledTimes(worktrees)
    expect(w.mgr.table.starting.size).toBe(0)
  })

  it.each(starts)('and one of %s that never answers holds that host no longer than its limit', async (_, prepare) => {
    const w = await late(prepare)
    const host = ends(w)
    await vi.advanceTimersByTimeAsync(LATE_PROCESSES_MS)
    await host.leaving
    expect(w.adapter.lateHandle).toBeNull()
  })

  it('while a session woken again gets its own events, and each late process is waited for', async () => {
    const w = await world()
    const id = await w.asleep()
    vi.useFakeTimers()
    w.adapter.hangCreate = true
    const answers: (() => void)[] = []
    for (let i = 0; i < 2; i++) {
      w.adapter.resolveLate = null
      const woken = w.wake(id)
      await w.hung()
      await vi.advanceTimersByTimeAsync(150_100)
      expect(await woken).toMatchObject({ resumed: false })
      answers.push(w.adapter.resolveLate!)
    }
    w.adapter.hangCreate = false
    expect(await w.wake(id)).toMatchObject({ resumed: true })
    w.events.length = 0
    w.adapter.last!.emitDelta('here')
    expect(w.events).toMatchObject([{ type: 'message_delta', text: 'here' }])
    const host = ends(w)
    answers[1]!()
    await vi.advanceTimersByTimeAsync(1)
    expect(host.ended()).toBe(false)
    answers[0]!()
    await host.leaving
  })
})

describe('a session that does not wake is asleep as before', () => {
  it('when it was withdrawn: its process is stopped, and its window and app link go', async () => {
    const w = await world()
    const id = await w.asleep()
    const close = w.appLink()
    w.nextHandle(() => {
      w.mgr.processes.leaving.set(id, { why: 'deleted' })
      return {}
    })
    expect(await w.wake(id)).toMatchObject({ resumed: false, reason: w.mgr.sessionTexts.wakeRefused({ why: 'deleted' }) })
    expect(w.adapter.last!.disposed).toBe(true)
    expect(w.live(id)).toEqual([false, false])
    expect(close).toHaveBeenCalled()
  })

  it('when its launch options cannot be made, its app link is closed', async () => {
    const w = await world()
    const id = await w.asleep()
    const close = w.appLink()
    vi.spyOn(w.mgr.tools, 'calls').mockImplementationOnce(() => {
      throw new Error('no tools')
    })
    expect(await w.wake(id)).toMatchObject({ resumed: false, reason: 'no tools' })
    expect(close).toHaveBeenCalled()
  })

  it('when a step after its process is up throws, the process is closed before the answer', async () => {
    const w = await world()
    const id = await w.asleep()
    let closed = false
    w.nextStepFails()
    w.nextHandle(() => ({
      dispose: async () => {
        await new Promise((r) => setImmediate(r))
        closed = true
      },
    }))
    expect(await w.wake(id)).toMatchObject({ resumed: false, reason: 'the disk is full' })
    expect([closed, ...w.live(id)]).toEqual([true, false, false])
    expect(w.events.filter((e) => e.type === 'session_live')).toEqual([])
    expect(await w.wake(id)).toMatchObject({ resumed: true })
  })

  it('when its state cannot be stored once it was said to be live, it is said not to be', async () => {
    const w = await world()
    const id = await w.asleep()
    vi.spyOn(w.store.sessions, 'upsertSession').mockImplementationOnce(() => {
      throw new Error('the disk is full')
    })
    expect(await w.wake(id)).toMatchObject({ resumed: false, reason: 'the disk is full' })
    expect(w.adapter.last!.disposed).toBe(true)
    expect(w.live(id)).toEqual([false, false])
    expect(w.events.filter((e) => e.type === 'session_live')).toMatchObject([{ live: true }, { live: false }])
    expect(await w.wake(id)).toMatchObject({ resumed: true })
  })
})

describe('a session comes up only while its project is trusted', () => {
  type World = Awaited<ReturnType<typeof world>>
  const NOT_TRUSTED = expect.stringMatching(/not trusted/)
  const STOPPED = expect.stringMatching(/^Stopped the agent: this project is no longer trusted\./)
  const said = (w: World) => w.events.flatMap((e) => (e.type === 'notice' ? [e.text] : []))

  it('a new one leaves nothing, and its worktree goes once its process has ended', async () => {
    const w = await world()
    const close = w.appLink()
    const discarded = w.discardOnceEnded(() => w.adapter.last)
    w.trustAsItStarts(false)
    await expect(w.start({ worktree: true, initialPrompt: 'hello' })).rejects.toMatchObject({ message: NOT_TRUSTED, data: { step: 'start', left: [] } })
    expect(w.adapter.last!.sent).toEqual([])
    expect(discarded).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalled()
    w.nothingOf()
    expect(said(w)).toEqual([])
  })

  const wakes = async (w: World, id: string) => expect(await w.wake(id)).toMatchObject({ resumed: false, reason: NOT_TRUSTED })
  const forgets = (w: World) => {
    vi.spyOn(w.adapter, 'createSession').mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'conversation_gone' }))
  }
  it.each([
    ['woken', () => {}, wakes],
    ['woken by a message', () => {}, (w: World, id: string) => expect(w.mgr.inputs.send(id, 'hello')).rejects.toThrow(/not trusted/)],
    ['started over', forgets, wakes],
  ])('one %s stays asleep, its process is stopped, and the reason is said once', async (_, before, come) => {
    const w = await world()
    const id = await w.asleep()
    const old = w.adapter.last
    const close = w.appLink()
    before(w)
    w.trustAsItStarts(false)
    await come(w, id)
    expect(w.adapter.last).not.toBe(old)
    expect([w.adapter.last!.disposed, w.adapter.last!.sent, ...w.live(id)]).toEqual([true, [], false, false])
    expect(close).toHaveBeenCalled()
    expect(w.events.filter((e) => e.type === 'session_live')).toEqual([])
    expect(said(w)).toEqual([STOPPED])
  })

  it.each([
    ['before', (w: World) => void vi.spyOn(w.mgr.toolRegistry, 'readyToStart').mockImplementationOnce(() => Promise.resolve().then(() => w.trust(false))), 0],
    [
      'just before',
      (w: World) =>
        void vi.mocked(folderMissing).mockImplementationOnce(async () => {
          w.trust(false)
          return false
        }),
      0,
    ],
    ['once', (w: World) => w.trustAsItStarts(false), 1],
  ])('one restarted has no process when trust is removed %s the new one is up, and the reason is said once', async (_, change, started) => {
    const w = await world()
    const { id } = await w.start()
    const starting = vi.spyOn(w.adapter, 'createSession')
    w.events.length = 0
    const before = w.adapter.last!
    change(w)
    expect(await w.mgr.processes.restartSession(id, 'model_change')).toMatchObject({ resumed: false, reason: NOT_TRUSTED })
    expect(starting).toHaveBeenCalledTimes(started)
    expect([before.disposed, w.adapter.last!.disposed, ...w.live(id)]).toEqual([true, true, false, false])
    expect(w.events.filter((e) => e.type === 'session_live')).toMatchObject([{ live: false, reason: 'restart_failed' }])
    expect(said(w)).toEqual([STOPPED])
  })

  it('one whose folder is gone too says that its project is no longer trusted', async () => {
    const w = await world()
    const { id } = await w.start()
    w.events.length = 0
    vi.mocked(folderMissing).mockImplementationOnce(async () => {
      w.trust(false)
      return true
    })
    expect(await w.mgr.processes.restartSession(id, 'model_change')).toMatchObject({ resumed: false, reason: NOT_TRUSTED })
    expect(w.live(id)).toEqual([false, false])
    expect(said(w)).toEqual([STOPPED])
  })

  it('one restarted says it also while another session of the project is slow to close', async () => {
    const w = await world()
    await w.start()
    let close = () => {}
    w.adapter.last!.dispose = () => new Promise<void>((r) => (close = r))
    w.nextHandle(() => ({ externalId: 'ext-2' }))
    const { id } = await w.start()
    w.events.length = 0
    w.trustAsItStarts(false)
    expect(await w.mgr.processes.restartSession(id)).toMatchObject({ resumed: false, reason: NOT_TRUSTED })
    expect(w.events.filter((e) => e.type === 'notice' && e.sessionId === id)).toMatchObject([{ text: STOPPED }])
    close()
  })

  it('one restarted says once what became of it when trust is given back while its old process closes (#3000)', async () => {
    const w = await world()
    const { id } = await w.start()
    let close = () => {}
    w.adapter.last!.dispose = () => new Promise<void>((r) => (close = r))
    w.events.length = 0
    w.trust(false)
    await vi.waitFor(() => expect(w.mgr.processes.processesClosing.has(id)).toBe(true))
    w.trust(true)
    expect(said(w)).toEqual([])
    close()
    await vi.waitFor(() => expect(said(w)).toEqual([expect.stringMatching(/^Restarted the agent to apply this project's new trust/)]))
    expect(w.live(id)).toEqual([true, true])
  })

  it('one that did not wake owes nothing for a trust that changed meanwhile', async () => {
    const w = await world()
    const id = await w.asleep()
    vi.spyOn(w.adapter, 'createSession').mockImplementationOnce(async () => {
      w.trust(false)
      w.trust(true)
      throw new Error('no answer')
    })
    expect(await w.wake(id)).toMatchObject({ resumed: false, reason: 'no answer' })
    expect(await w.mgr.processes.restartSession(id)).toMatchObject({ resumed: true })
    expect(said(w)).toEqual([])
  })

  it('one whose process crashed owes no notice for a trust that changed before', async () => {
    const w = await world()
    const { id } = await w.start()
    await w.mgr.inputs.send(id, 'work')
    w.trust(false)
    w.adapter.last!.emitEvent({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: true } })
    w.trust(true)
    expect(await w.mgr.processes.restartSession(id)).toMatchObject({ resumed: true })
    expect(said(w)).toEqual([])
  })

  it('the trust that counts is the one at the end of the start', async () => {
    const w = await world()
    const id = await w.asleep()
    w.trustAsItStarts(false, true, false)
    expect(await w.wake(id)).toMatchObject({ resumed: false })
    expect([w.adapter.last!.disposed, ...w.live(id)]).toEqual([true, false, false])
    expect(said(w)).toEqual([STOPPED])
    w.trust(true)
    w.events.length = 0
    w.trustAsItStarts(false, true)
    expect(await w.wake(id)).toMatchObject({ resumed: true })
    expect([w.adapter.last!.disposed, ...w.live(id)]).toEqual([false, true, true])
    expect(w.mgr.restartPolicy.rightsChanged(id)).toBe(false)
    expect(said(w)).toEqual([])
  })
})
