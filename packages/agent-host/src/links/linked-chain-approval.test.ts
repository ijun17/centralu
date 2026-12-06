import { afterEach, describe, expect, it } from 'vitest'
import type { LinkedApproveParams } from '@cc/protocol'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, H1, W1, remoteChild } from './reverse-link.test-helpers.js'
import { linkedApprovals } from './apps-across.js'
import { recordStartingHub } from '../sessions/hub-preset.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * A hop of an app chain made for a session of the other host is decided by that session's own host (#2633, owner 12-06, review D2): the ask
 * crosses the link (`host.approveAppCall` to a machine, `hub.approveAppCall` to a hub), the card stands in that session's slot there, and its
 * answer comes back. A withdrawal here withdraws the card there (`call.cancel`). Two real hosts in one process, wired as main.ts wires them
 */

afterEach(runCleanups)

async function linked() {
  const machine = await machineHost({ sessions: ['w1'], apps: true })
  const hub = await hubHost(machine.port, { apps: true, children: [remoteChild('w1')] })
  await eventually(() => hub.machine().status === 'connected')
  await eventually(() => machine.hubs.appsPeer(hub.id)?.answers === true)
  recordStartingHub(machine.store.settings, W1, { id: hub.id, name: hub.name, apps: true })
  return { machine, hub }
}

const ask = (session: string): LinkedApproveParams => ({ session, app: 'board', tool: 'poke', args: { to: 1 }, unasked: false, waitMs: 60_000 })
const cardOf = (host: { mgr: { listSessions(): { id: string; pendingApproval?: { requestId: string } | null }[] } }, id: string) =>
  host.mgr.listSessions().find((s) => s.id === id)?.pendingApproval ?? null

describe('a chain hop for a linked host session is decided there (review D2)', () => {
  it("the hub asks the machine: the card stands in the machine session's slot; deny refuses, allow lets it run", async () => {
    const { machine, hub } = await linked()
    const decide = linkedApprovals({ machines: hub.links })
    const denied = decide('m1', ask(W1), new AbortController().signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    machine.mgr.inputs.respondApproval(W1, cardOf(machine, W1)!.requestId, 'deny')
    expect(await denied).toEqual({ refused: 'The person denied this call. Nothing ran.' })
    const allowed = decide('m1', ask(W1), new AbortController().signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    machine.mgr.inputs.respondApproval(W1, cardOf(machine, W1)!.requestId, 'allow')
    expect(await allowed).toEqual({ refused: null })
  })

  it("the machine asks the hub: the card stands in the hub session's slot", async () => {
    const { machine, hub } = await linked()
    const asked = linkedApprovals({ hubs: machine.hubs })(hub.id, ask(H1), new AbortController().signal)!
    await eventually(() => cardOf(hub, H1) !== null)
    hub.mgr.inputs.respondApproval(H1, cardOf(hub, H1)!.requestId, 'deny')
    expect(await asked).toEqual({ refused: 'The person denied this call. Nothing ran.' })
  })

  it("an abort on the hub withdraws the machine's card (call.cancel)", async () => {
    const { machine, hub } = await linked()
    const abort = new AbortController()
    const asked = linkedApprovals({ machines: hub.links })('m1', ask(W1), abort.signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    abort.abort()
    await expect(asked).rejects.toThrow('The call was cancelled')
    await eventually(() => cardOf(machine, W1) === null)
  })
})
