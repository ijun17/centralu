import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, W1 } from './reverse-link.test-helpers.js'
import { isObj } from '../kernel/json-value.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * Done on a row of a linked machine whose link is down (#2815). Done is the person's own record of having looked: the hub
 * keeps it, its lists say it at once, and the machine takes it at its next hello. Two real hosts linked over a loopback socket.
 */

afterEach(runCleanups)

describe('Done on a row of a machine that is not connected (#2815)', () => {
  it('is answered and listed at once, and the machine learns it when the link is back', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port, { mail: true })
    await eventually(() => hub.machine().status === 'connected')
    await hub.router.handle('sessions.list', {})
    const there = () => machine.mgr.table.listSessions().find((s) => s.id === W1)!
    const listed = async () => {
      const list = (await hub.router.handle('sessions.list', {})) as unknown[]
      const row = list.find((s) => isObj(s) && s.id === `m1.${W1}`)
      return isObj(row) ? row.lastReadSeq : undefined
    }

    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)
    await expect(hub.router.handle('sessions.markRead', { sessionId: `m1.${W1}`, seq: 7 }, { client: 1, rights: 'full', window: true })).resolves.toEqual({ ok: true })
    expect(await listed()).toBe(7)
    expect(there().lastReadSeq).toBe(0)

    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    // The hello gives the marks and lets each go once the machine answered, before the link is said connected (`onHello`)
    await eventually(() => hub.machine().status === 'connected')
    expect(there().lastReadSeq).toBe(7)
    expect(hub.store.settings.list('hub.pendingSessionMarks', () => true).read()).toEqual([])
  })

  it('a Done given while the machine is coming back, after the hello gave its marks, reaches it in the same hello', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port, { mail: true })
    await eventually(() => hub.machine().status === 'connected')
    await hub.router.handle('sessions.list', {})
    const there = () => machine.mgr.table.listSessions().find((s) => s.id === W1)!
    const m1 = hub.links.get('m1')!
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !m1.reachable)

    // The person's Done lands between the marks given and the machine's lists read, as the router keeps it while not connected
    const apply = m1.sessionMarks.apply.bind(m1.sessionMarks)
    let once = true
    vi.spyOn(m1.sessionMarks, 'apply').mockImplementation(async (call, up) => {
      await apply(call, up)
      if (once) {
        once = false
        m1.sessionMarks.keep(W1, 9, false)
      }
    })
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => there().lastReadSeq === 9)
    await eventually(() => hub.machine().status === 'connected')
    const row = (m1.lastKnown('sessions') ?? []).find((s) => isObj(s) && s.id === W1)
    expect(isObj(row) && row.lastReadSeq).toBe(9)
  })
})
