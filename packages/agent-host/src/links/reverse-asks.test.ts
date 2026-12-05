import { afterEach, describe, expect, it } from 'vitest'
import { LinkedHubs } from './linked-hubs.js'
import { reverseCalls } from './reverse-calls.js'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost } from './reverse-link.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * The reverse direction (#550, docs/plans/remote-hub.md §12.7): a hub offers itself to a linked machine. Real hosts in one process, each with its own store, session manager, RPC handler
 * and server, wired as main.ts wires them; only the transport is loopback instead of ssh.
 */

afterEach(runCleanups)

describe('several hubs, and builds from before the reverse direction (#550)', () => {
  it('a machine that does not take the offer: the hub’s row says it is told again, while the switch is on', async () => {
    const machine = await machineHost({ without: ['host.hubOffer'] })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await hub.router.handle('machines.setAsks', { machineId: 'm1', on: true })
    await eventually(() => !!hub.machine().asks?.note)
    expect(hub.machine().asks).toEqual({ on: true, note: expect.stringContaining('Remote box could not be told yet (') })
    await hub.router.handle('machines.setAsks', { machineId: 'm1', on: false })
    expect(hub.machine().asks).toEqual({ on: false, note: null })
  })

  it("shows a hub under a label none of this host's own machines has, in mail", async () => {
    const hubs = new LinkedHubs({ call: async () => ({}), machines: () => ['studio'] })
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Studio', label: 'studio' }, on: true, mail: true, you: 'm1' })
    expect(hubs.peer('hub-00000001')?.label).toBe('studio-2')
  })

  // ask_project went (design §9): an older machine that still asks gets the unknown-method error (docs/protocol.md §3.2)
  it('answers hub.projects and hub.askProject as methods it does not have', async () => {
    const answer = reverseCalls({})
    for (const method of ['hub.projects', 'hub.askProject']) {
      await expect(answer({ id: 'm1', name: 'Box' }, method, {}, new AbortController().signal, () => {})).rejects.toThrow(`Unknown method: ${method}.`)
    }
  })
})
