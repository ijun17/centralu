import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { ui } from './linked-pair.test-helpers.js'
import { hubHost, machineHost, W1 } from './reverse-link.test-helpers.js'
import { isObj } from '../kernel/json-value.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)

const AT_HUB = `m1.${W1}`

async function rig(before?: (machine: Awaited<ReturnType<typeof machineHost>>) => void) {
  const machine = await machineHost()
  before?.(machine)
  const hub = await hubHost(machine.port, { mail: true })
  await eventually(() => hub.machine().status === 'connected')
  const [a, b] = [await ui(hub.port), await ui(hub.port)]
  const there = () => machine.mgr.table.listSessions().find((s) => s.id === W1)!
  const listed = async () => ((await b.call('sessions.list')) as Record<string, unknown>[]).find((s) => s.id === AT_HUB)!
  const copy = () => (hub.links.get('m1')!.lastKnown('sessions') ?? []).filter(isObj).find((s) => s.id === W1)!
  const says = (text: string) => machine.mgr.events.onEvent({ type: 'notice', level: 'info', sessionId: W1, text })
  const turn = async (text: string) => {
    await machine.mgr.inputs.send(W1, text)
    await eventually(() => there().state === 'waiting_input')
  }
  const drop = async () => {
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)
  }
  const reads = (w: typeof b) => w.events().filter((e) => e.type === 'session_read').map((e) => [e.sessionId, e.lastReadSeq])
  return { machine, hub, a, b, there, listed, copy, says, turn, drop, reads }
}

describe('a read of a linked session (#2990)', () => {
  it('reaches the other windows of the hub and its copy, read there or on the machine itself, and stays after the link drops', async () => {
    const { machine, a, b, there, listed, copy, turn, drop, reads } = await rig()
    await turn('hello')
    const first = there().lastSeq
    expect(there().lastReadSeq).toBeLessThan(first)
    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: first })
    await eventually(() => reads(b).length === 1)
    expect(copy().lastReadSeq).toBe(first)

    await turn('again')
    const own = await ui(machine.port)
    await own.call('sessions.markRead', { sessionId: W1, seq: there().lastSeq })
    await eventually(() => reads(b).length === 2)
    expect(reads(b)).toEqual([[AT_HUB, first], [AT_HUB, there().lastSeq]])
    await drop()
    expect(await listed()).toMatchObject({ unreachable: true, lastReadSeq: there().lastSeq })
  })

  it('stops at what was read when a new message crosses it, in both orders', async () => {
    const { a, b, there, copy, says, turn, reads } = await rig()
    await turn('hello')
    const old = there().lastSeq
    says('before the read')
    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: old })
    await eventually(() => reads(b).length === 1)
    expect([there().lastSeq, there().lastReadSeq, copy().lastReadSeq]).toEqual([old + 1, old, old])

    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: old + 1 })
    says('after the read')
    await eventually(() => b.events().at(-1)?.seq === old + 2)
    expect([there().lastSeq, there().lastReadSeq, copy().lastReadSeq]).toEqual([old + 2, old + 1, old + 1])
    expect(reads(b)).toEqual([[AT_HUB, old], [AT_HUB, old + 1]])
  })

  it('made while the machine is away is told to the other windows; one that comes late or twice moves nothing back', async () => {
    const { machine, hub, a, b, there, copy, turn, drop, reads } = await rig()
    await turn('hello')
    const last = there().lastSeq
    await drop()
    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: last })
    await eventually(() => reads(b).length === 1)
    expect([copy().lastReadSeq, there().lastReadSeq]).toEqual([last, last - 1])
    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: last - 1 })
    expect(copy().lastReadSeq).toBe(last)
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => there().lastReadSeq === last)
    machine.server.broadcast({ type: 'session_read', sessionId: W1, lastReadSeq: 1 })
    await eventually(() => reads(b).at(-1)![1] === 1)
    expect(copy().lastReadSeq).toBe(last)
  })

  it('on a machine too old to tell it, the copy still follows what the person sent there', async () => {
    const { a, b, there, copy, turn, reads } = await rig((machine) => {
      const broadcast = machine.server.broadcast.bind(machine.server)
      vi.spyOn(machine.server, 'broadcast').mockImplementation((e) => void (e.type === 'session_read' || broadcast(e)))
    })
    await turn('hello')
    await a.call('sessions.markRead', { sessionId: AT_HUB, seq: there().lastSeq })
    await turn('again')
    await eventually(() => copy().lastReadSeq === there().lastReadSeq)
    expect(there().lastReadSeq).toBe(there().lastSeq - 1)
    expect(reads(b)).toEqual([])
  })
})

it("the star of a linked session stays in the hub's copy after the link drops (#2990)", async () => {
  const { a, listed, copy, drop } = await rig()
  await a.call('sessions.setStarred', { sessionId: AT_HUB, starred: true })
  await eventually(() => copy().starred === true)
  await drop()
  expect(await listed()).toMatchObject({ unreachable: true, starred: true })
})
