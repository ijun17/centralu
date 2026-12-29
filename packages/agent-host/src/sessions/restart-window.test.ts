import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type FakeHandle, managerWorld, projectDirs } from './manager.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { memoryUpdateFolder } from '../updates/updates.test-helpers.js'
import { LATE_PROCESSES_MS } from './host-tenure.js'

describe('a session whose process is being restarted (#2994)', () => {
  let w: ReturnType<typeof managerWorld>
  let id: string
  let cwd: string
  let projectId: string
  let updateResume: ReturnType<typeof memoryUpdateFolder>
  const folder = projectDirs()
  const another = async () => (await w.mgr.starts.createSession({ projectId, cwd, tool: 'claude' })).id
  beforeEach(async () => {
    updateResume = memoryUpdateFolder()
    w = managerWorld({ updateResume })
    cwd = folder('cc-restart-window-')
    projectId = (await trustedProject(w.mgr, cwd)).id
    id = await another()
  })
  afterEach(async () => {
    vi.useRealTimers()
    await w.mgr.tenure.disposeAll()
    w.store.close()
  })

  const session = () => w.mgr.table.listSessions().find((s) => s.id === id)!
  const asleep = () => w.adapter.last!.emitEvent({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
  const held = (h: FakeHandle) => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    h.dispose = async () => {
      await gate
      h.disposed = true
    }
    return release
  }

  it.each(['at rest', 'in a turn'])('a card the host raises while the process closes %s stands in the new process, and its answer arrives', async (when) => {
    if (when === 'in a turn') await w.mgr.inputs.send(id, 'work')
    const close = held(w.adapter.last!)
    const restarting = w.mgr.processes.restartSession(id)
    const asked = w.mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'One asks Two' }, undefined, { requestId: 'xp-1' })
    expect(session().pendingApproval?.requestId).toBe('xp-1')
    close()
    await restarting
    expect(session()).toMatchObject({ live: true, state: 'idle', pendingApproval: { requestId: 'xp-1' } })
    w.mgr.inputs.respondApproval(id, 'xp-1', 'allow')
    expect(await asked).toBe('allow')
    expect(session()).toMatchObject({ pendingApproval: null })
    expect(session().state).not.toBe('working')
  })

  it('a restart held at rest for an input that then came to nothing is done before the next message, which the new process gets', async () => {
    const old = w.adapter.last!
    old.queuedInputs = () => 1
    expect((await w.mgr.sessionSettings.updateSettings(id, { model: 'new' })).applied).toBe('after_turn')
    old.queuedInputs = () => 0
    await w.mgr.inputs.send(id, 'hello')
    expect([old.disposed, old.sent]).toEqual([true, []])
    expect(w.adapter.lastOpts?.model).toBe('new')
    expect(w.adapter.last!.sent).toEqual(['hello'])
  })

  it('a host that ends while the process closes starts no other one', async () => {
    const old = w.adapter.last!
    const close = held(old)
    const restarting = w.mgr.processes.restartSession(id)
    void restarting.catch(() => {})
    const leaving = w.mgr.tenure.disposeAll()
    close()
    await leaving
    await restarting.catch(() => {})
    expect(w.adapter.last).toBe(old)
    expect(old.disposed).toBe(true)
  })

  it.each([
    ['restarting', () => w.mgr.processes.restartSession(id)],
    ['waking', () => {
      asleep()
      return w.mgr.processes.resumeSession(id)
    }],
    ['being created', another],
  ])('a host that ends while the process of a session %s comes up ends once that one is closed', async (_, start) => {
    w.adapter.hangCreate = true
    const starting = start()
    void starting.catch(() => {})
    await eventually(() => w.adapter.resolveLate !== null)
    let left = false
    const leaving = w.mgr.tenure.disposeAll().then(() => (left = true))
    await new Promise(setImmediate)
    expect(left).toBe(false)
    w.adapter.resolveLate!()
    await leaving
    expect(w.adapter.lateHandle?.disposed).toBe(true)
    expect(w.mgr.table.listSessions().map((s) => [s.id, s.live])).toEqual([[id, false]])
  })

  it('a host that ends for an update waits no longer than its bound for a session that does not come up, and records the turns it ends', async () => {
    w.adapter.last!.externalId = 'ext-working'
    await w.mgr.inputs.send(id, 'long work')
    const other = await another()
    w.adapter.last!.emitEvent({ type: 'session_live', sessionId: other, live: false, reason: 'asleep' })
    w.adapter.hangCreate = true
    const starting = w.mgr.processes.resumeSession(other)
    await eventually(() => w.adapter.resolveLate !== null)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    w.mgr.tenure.stopForUpdate()
    let left = false
    const leaving = w.mgr.tenure.disposeAll().then(() => (left = true))
    await vi.advanceTimersByTimeAsync(LATE_PROCESSES_MS - 1)
    expect(left).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await leaving
    expect(updateResume.ids()).toEqual([id])
    w.adapter.resolveLate!()
    await starting
  })

  it('a trust changed while a card of the host stands at rest is applied once the last card is answered', async () => {
    const old = w.adapter.last!
    for (const requestId of ['xp-1', 'xp-2']) void w.mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'One asks Two' }, undefined, { requestId })
    await w.mgr.projects.registry.setProjectTrusted(projectId, false)
    w.mgr.inputs.respondApproval(id, 'xp-1', 'allow')
    expect(session()).toMatchObject({ live: true, pendingApproval: { requestId: 'xp-2' } })
    await new Promise(setImmediate)
    expect(old.disposed).toBe(false)
    w.mgr.inputs.respondApproval(id, 'xp-2', 'allow')
    await eventually(() => old.disposed)
  })

  describe('asked for while the session wakes', () => {
    let started: FakeHandle[]
    let reading: Promise<void>
    let read: () => void
    let launching: Promise<void> | null
    beforeEach(() => {
      asleep()
      started = []
      launching = null
      const create = w.adapter.createSession.bind(w.adapter)
      vi.spyOn(w.adapter, 'createSession').mockImplementation(async (...a) => {
        const hold = launching
        launching = null
        await hold
        const h = await create(...a)
        started.push(h)
        return h
      })
      let begun = () => {}
      reading = new Promise((r) => (begun = r))
      const history = new Promise<never[]>((r) => (read = () => r([])))
      Object.assign(w.adapter, { readExternalHistory: () => (begun(), history) })
    })
    const restart = () => w.mgr.processes.restartSession(id)
    const wake = () => w.mgr.processes.resumeSession(id)
    const oneNewProcess = () => {
      expect(started.map((h) => h.disposed)).toEqual([true, false])
      expect(session().live).toBe(true)
    }

    it('it waits for the wake, then a new process runs', async () => {
      const waking = wake()
      await reading
      const restarting = restart()
      expect(await w.mgr.processes.sleepSession(id)).toBe(false)
      read()
      expect(await waking).toMatchObject({ resumed: true })
      expect(await restarting).toMatchObject({ resumed: true })
      oneNewProcess()
    })

    it('from a step of the wake itself it does not wait for itself', async () => {
      let restarting: ReturnType<typeof restart> | undefined
      Object.assign(w.adapter, { readExternalHistory: async () => {
        restarting ??= restart()
        return []
      } })
      await wake()
      expect(await restarting).toMatchObject({ resumed: true })
      oneNewProcess()
    })

    it('twice it starts one new process', async () => {
      void wake()
      await reading
      const both = [restart(), restart()]
      read()
      expect(await Promise.all(both)).toMatchObject([{ resumed: true }, { resumed: true }])
      oneNewProcess()
    })

    it('the message that woke it reaches the new process', async () => {
      const sending = w.mgr.inputs.send(id, 'hello')
      await reading
      const restarting = restart()
      read()
      await Promise.all([sending, restarting])
      oneNewProcess()
      expect(started.map((h) => h.sent)).toEqual([[], ['hello']])
    })

    it('what is written while it wakes arrives behind the message that woke it, in the order written', async () => {
      const sending = [w.mgr.inputs.send(id, 'one')]
      await reading
      sending.push(w.mgr.events.deliverMail(id, { text: 'two', line: '' }), w.mgr.inputs.send(id, 'three'))
      read()
      await Promise.all(sending)
      expect(started.map((h) => h.sent)).toEqual([['one', 'two', 'three']])
    })

    it('a Stop gives back every message that waits for the process, and the next one is sent', async () => {
      const sent = ['one', 'two'].map((text) => expect(w.mgr.inputs.send(id, text)).rejects.toThrow('Stopped before it was sent.'))
      await reading
      w.mgr.inputs.interrupt(id)
      await Promise.all(sent)
      const next = w.mgr.inputs.send(id, 'three')
      read()
      await next
      expect(started.map((h) => h.sent)).toEqual([['three']])
      expect(w.store.messages.loadMessages(id, 10).filter((m) => m.role === 'user').map((m) => m.payload)).toEqual([expect.objectContaining({ text: 'three' })])
    })

    it('a tool that ends as it opens is started once for a message, which comes back, and again for the next one', async () => {
      const sending = expect(w.mgr.inputs.send(id, 'one')).rejects.toThrow('ended while it was opening')
      await reading
      started[0]!.emitEvent({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: true } })
      read()
      await sending
      expect(started.map((h) => h.sent)).toEqual([[]])
      await w.mgr.inputs.send(id, 'two')
      expect(started.map((h) => h.sent)).toEqual([[], ['two']])
    })

    it('one start that fails gives back every message that waits for it, in the order written', async () => {
      const back: string[] = []
      w.adapter.failCreate = 'no answer'
      await Promise.all(['one', 'two'].map((text) => w.mgr.inputs.send(id, text).catch((e: Error) => back.push(`${text}: ${e.message}`))))
      expect(back).toEqual(['one', 'two'].map((text) => `${text}: Could not resume the conversation: no answer`))
      expect(w.adapter.createSession).toHaveBeenCalledTimes(1)
      expect(w.store.messages.loadMessages(id, 10)).toEqual([])
    })

    it.each([
      ['is archived', () => w.mgr.archive.trash.trashSession(id), /Could not resume the conversation/],
      ['has its folder removed', () => void vi.spyOn(w.mgr.worktree.worktrees, 'worktreeCleanupBlocks').mockReturnValue(true), /The session worktree is being removed/],
    ])('a session that %s while messages wait for it gives them back', async (_, goes, words) => {
      let settle = () => {}
      launching = new Promise((r) => (settle = r))
      const sent = ['one', 'two'].map((text) => expect(w.mgr.inputs.send(id, text)).rejects.toThrow(words))
      await eventually(() => launching === null)
      const gone = goes()
      settle()
      read()
      await Promise.all([...sent, gone])
      expect(started.flatMap((h) => h.sent)).toEqual([])
    })

    const message = () => w.mgr.inputs.send(id, 'hello')
    const mail = () => w.mgr.events.deliverMail(id, { text: 'hello', line: '' })
    const model = () => w.mgr.sessionSettings.updateSettings(id, { model: 'new' })
    it.each([
      ['a message that wakes it, then a model', message, model],
      ['a mail that wakes it, then a model', mail, model],
      ['a model, then a message', model, message],
      ['a model, then a mail', model, mail],
    ])('%s: the input arrives once, at the process that stays', async (_, first, second) => {
      const wakes = first === message || first === mail
      const waking = wakes ? first() : wake()
      await reading
      const rest = wakes ? [second()] : [first(), second()]
      read()
      await Promise.all([waking, ...rest])
      expect(started.flatMap((h) => h.sent)).toEqual(['hello'])
      expect(started.map((h) => [h.disposed, h.sent.length])).toEqual(started.map((h) => (h === started.at(-1) ? [false, 1] : [true, 0])))
    })

    it.each([
      ['has come up', [true, false], undefined],
      ['has failed', [false], new Error('no answer')],
    ])('while the first process is still starting, it starts another once that one %s', async (_, disposed, failure) => {
      let settle = () => {}
      launching = new Promise((ok, fail) => (settle = () => (failure ? fail(failure) : ok())))
      const waking = wake().catch(() => null)
      await eventually(() => launching === null)
      const restarting = restart()
      settle()
      read()
      await waking
      expect(await restarting).toMatchObject({ resumed: true })
      expect(started.map((h) => h.disposed)).toEqual(disposed)
      expect(session().live).toBe(true)
    })

    it.each(['closes', 'starts', 'reads its history'])('a setting changed while a restart %s is what the session runs with at its end', async (phase) => {
      if (phase !== 'reads its history') read()
      let settle = () => {}
      const held = new Promise<void>((r) => (settle = r))
      const waking = wake()
      if (phase === 'reads its history') await reading
      else await waking
      if (phase === 'closes') started[0]!.dispose = () => held
      if (phase === 'starts') launching = held
      const restarting = restart()
      if (phase === 'starts') await eventually(() => launching === null)
      const changing = w.mgr.sessionSettings.updateSettings(id, { verbosity: 'low' })
      settle()
      read()
      await Promise.all([waking, restarting, changing])
      expect(started.at(-1)!.disposed).toBe(false)
      expect(session().live).toBe(true)
    })

    it.each([
      ['a deleted session', () => w.mgr.archive.trash.trashSession(id)],
      ['a host that ends', () => w.mgr.tenure.disposeAll()],
    ])('%s meanwhile is left without a process', async (_, end) => {
      const waking = wake()
      await reading
      const restarting = restart()
      const refused = expect(restarting).rejects.toThrow()
      const ended = end()
      read()
      await Promise.all([waking, ended, refused])
      expect(started.map((h) => h.disposed)).toEqual([true])
    })
  })
})
