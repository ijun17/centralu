import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, W1, W2, W3 } from './reverse-link.test-helpers.js'
import { withMachine } from './linked-pair.test-helpers.js'
import { RemoteClient } from './remote-client.js'
import { SessionMirror } from './session-mirror.js'
import { storeMirror } from './stored.js'
import { sessionAddress } from '../kernel/address.js'
import { isObj } from '../kernel/json-value.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(async () => {
  vi.restoreAllMocks()
  await runCleanups()
})

async function rig() {
  const machine = await machineHost()
  const hub = await hubHost(machine.port, { mail: true })
  await eventually(() => hub.machine().status === 'connected')
  await hub.router.handle('sessions.list', {})
  const row = () => {
    const s = (hub.links.get('m1')!.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === W1)
    return isObj(s) ? s : undefined
  }
  const inbox = () => hub.mail!.across.foreignState(sessionAddress(hub.id, `m1.${W1}`))
  const there = () => machine.mgr.table.listSessions().find((s) => s.id === W1)!
  return { machine, hub, row, inbox, there }
}

describe("the hub's copy of a linked machine's session state (#2288)", () => {
  it('says the turn ended once it ended there, and the card while it stood: the Inbox reads the same', async () => {
    const { machine, row, inbox, there } = await rig()
    expect(row()).toMatchObject({ state: 'idle' })
    await machine.mgr.inputs.send(W1, 'a question for you')
    await eventually(() => there().state === 'waiting_approval')
    const [card] = there().pendingQuestions
    await eventually(() => row()?.state === 'waiting_approval')
    expect(row()).toMatchObject({ pendingQuestions: [{ requestId: card!.requestId }], waitingSince: expect.any(Number) })
    expect(inbox()).toBe('waiting_approval')
    machine.mgr.inputs.answerQuestion(W1, card!.requestId, [{ question: 'Proceed?', answers: ['Yes'] }])
    await eventually(() => there().state === 'waiting_input')
    await eventually(() => row()?.state === 'waiting_input')
    expect(row()).toMatchObject({ pendingApproval: null, pendingQuestions: [], activity: null })
    expect(inbox()).toBe('waiting_input')
  })

  it('follows an activity too, as the rule writes it', async () => {
    const { machine, row } = await rig()
    await machine.mgr.inputs.send(W1, 'a long job')
    await eventually(() => row()?.state === 'working')
    machine.mgr.events.onEvent({ type: 'activity', sessionId: W1, activity: 'compacting' })
    await eventually(() => row()?.activity === 'compacting')
  })

  it("keeps a turn that ended while the connect's lists were still being read (#2288 review)", async () => {
    const machine = await machineHost()
    let release = () => {}
    machine.holdMethod('projects.list', new Promise<void>((r) => (release = r)))
    const hub = await hubHost(machine.port, { mail: true })
    const row = () => {
      const s = (hub.links.get('m1')!.lastKnown('sessions') ?? []).find((x) => isObj(x) && x.id === W1)
      return isObj(s) ? s : undefined
    }
    await eventually(() => row()?.state === 'idle')
    await machine.mgr.inputs.send(W1, 'hello')
    await eventually(() => row()?.state === 'waiting_input')
    release()
    await eventually(() => hub.machine().status === 'connected')
    expect(row()).toMatchObject({ state: 'waiting_input' })
  })

  it('keeps the rest of the row: only the state facts are written', async () => {
    const { machine, row } = await rig()
    const before = row()!
    await machine.mgr.inputs.send(W1, 'hello')
    await eventually(() => row()?.state === 'waiting_input')
    expect(row()).toMatchObject({ id: W1, name: before.name, projectId: before.projectId, createdAt: before.createdAt })
  })
})

describe('a stop heard from a linked machine (#3098)', () => {
  it('is not taken as read by the number the machine listed before it came', async () => {
    const mirror = new SessionMirror('m1', storeMirror(withMachine(new Store())))
    const interruption = { reason: 'limit', at: 1 }
    await mirror.askList('sessions', async () => [{ id: W1, lastSeq: 5, lastReadSeq: 5 }])
    mirror.follow(W1, { type: 'interruption', sessionId: W1, interruption })
    expect(mirror.lastKnown('sessions')).toEqual([{ id: W1, lastSeq: 5, interruption }])
  })
})

describe("what the hub hears while a linked machine's list is on its way (#3096)", () => {
  it.each(['connects', 'asks again'])('stands in its copy when the list was made before it, as the hub %s', async (when) => {
    const { machine, hub, row, there } = await rig()
    if (when === 'connects') {
      await hub.router.handle('machines.disconnect', { machineId: 'm1' })
      await eventually(() => !hub.links.get('m1')!.reachable)
    }
    const real = RemoteClient.prototype.call
    let crossed = false
    vi.spyOn(RemoteClient.prototype, 'call').mockImplementation(async function (this: RemoteClient, method, ...rest) {
      const answer = await real.call(this, method, ...rest)
      if (method !== 'sessions.list' || crossed) return answer
      crossed = true
      const send = (m: string, params: object) => real.call(this, m, { sessionId: W1, ...params })
      await send('sessions.rename', { name: 'renamed meanwhile' })
      await send('sessions.setStarred', { starred: true })
      await machine.mgr.inputs.send(W1, 'fail the turn')
      await eventually(() => there().state === 'error')
      machine.mgr.events.onEvent({ type: 'interruption', sessionId: W1, interruption: { reason: 'network', at: 1 } })
      await eventually(() => row()?.interruption !== null && row()?.interruption !== undefined)
      return answer
    })
    if (when === 'connects') await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    else await hub.router.handle('sessions.list', {})
    await eventually(() => crossed && hub.machine().status === 'connected')
    const { name, starred, state, lastSeq } = there()
    expect(row()).toMatchObject({ name, starred, state, lastSeq, interruption: { reason: 'network' } })
    expect([name, starred, state]).toEqual(['renamed meanwhile', true, 'error'])
  })

  it('adds a session made meanwhile, drops a deleted one, and takes only a new project from what is said of one the list already has', async () => {
    const mirror = new SessionMirror('m1', storeMirror(withMachine(new Store())))
    const rows = () => (mirror.lastKnown('sessions') ?? []).map((s) => (isObj(s) ? [s.id, s.name, s.projectId] : s))
    const made = (id: string) => mirror.follow(id, { type: 'session_created', sessionId: id, session: { id, name: 'as made', projectId: 'p2' } })
    await mirror.askList('sessions', async () => {
      made(W1)
      made(W2)
      mirror.follow(W3, { type: 'session_deleted', sessionId: W3 })
      return [W1, W3].map((id) => ({ id, name: 'as listed', projectId: 'p1' }))
    })
    expect(rows()).toEqual([[W1, 'as listed', 'p2'], [W2, 'as made', 'p2']])
  })
})

describe("what one linked session costs the hub's copy (#3164)", () => {
  async function counted(list: object[]) {
    const kept = storeMirror(withMachine(new Store()))
    const mirror = new SessionMirror('m1', kept)
    await mirror.askList('sessions', async () => list)
    return { mirror, read: vi.spyOn(kept, 'read'), one: vi.spyOn(kept, 'patchSession'), many: vi.spyOn(kept, 'patchSessions') }
  }

  it('follows a state change without reading every session of the machine', async () => {
    const { mirror, read } = await counted([W1, W2].map((id) => ({ id, state: 'idle', waitingSince: null, lastSeq: 1, ...sessionLiveDefaults() })))
    mirror.follow(W1, { type: 'state_change', sessionId: W1, state: 'working' })
    expect(read).not.toHaveBeenCalled()
    expect(mirror.lastKnown('sessions')).toMatchObject([{ id: W1, state: 'working' }, { id: W2, state: 'idle' }])
  })

  it('writes the last-active times of a connect in one go, only those that are newer, and nothing when none is', async () => {
    const at = Date.parse('2026-12-01T10:00:00Z')
    const { mirror, one, many } = await counted([{ id: W1 }, { id: W2, lastActive: 1 }, { id: W3, lastActive: at + 1 }])
    const rows = [W1, W2, W3].map((sessionId) => ({ sessionId, name: 'n', project: 'p', state: 'idle', tool: 'claude', lastActive: '2026-12-01 10:00' }))
    await mirror.stampFromList(async () => rows)
    expect(many).toHaveBeenCalledTimes(1)
    expect(one).not.toHaveBeenCalled()
    expect(mirror.lastKnown('sessions')).toEqual([{ id: W1, lastActive: at }, { id: W2, lastActive: at }, { id: W3, lastActive: at + 1 }])
    await mirror.stampFromList(async () => rows)
    expect(many).toHaveBeenCalledTimes(1)
  })
})
