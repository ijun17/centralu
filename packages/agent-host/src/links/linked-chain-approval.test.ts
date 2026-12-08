import { afterEach, describe, expect, it } from 'vitest'
import type { LinkedApproveParams } from '@cc/protocol'
import * as kit from '../apps/external/test-helpers.js'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, H1, W1, remoteChild } from './reverse-link.test-helpers.js'
import { linkedApprovals } from '../apps/apps.test-helpers.js'
import { recordStartingHub } from './starting-hub.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * A hop of an app chain made for a session of the other host is decided by that session's own host (#2633, owner 12-06, review D2): the ask
 * crosses the link (`host.approveAppCall` to a machine, `hub.approveAppCall` to a hub), the card stands in that session's slot there, and its
 * answer comes back; only for a session with an app call into the asking host (review H1). A withdrawal here withdraws the card there
 * (`call.cancel`). Two real hosts in one process, wired as main.ts wires them
 */

afterEach(runCleanups)

/** The machine's session `w1`, started by the hub, and the fixture app `board` in the hub's project that `w1` calls */
async function linked() {
  const machine = await machineHost({ sessions: ['w1'], apps: true })
  // Its copy in the machine's checkout gives the name `w1` calls; the hub's runs (reverse-app-calls.test.ts)
  machine.apps!.plant(kit, 'p-remote', 'board')
  const hub = await hubHost(machine.port, { apps: true, children: [remoteChild('w1')] })
  await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
  hub.apps!.plant(kit, 'p-hub', 'board')
  await eventually(() => hub.machine().status === 'connected')
  await eventually(() => machine.hubs.appsPeer(hub.id)?.answers === true)
  recordStartingHub(machine.store.settings, W1, { id: hub.id, name: hub.name, apps: true })
  const live = machine.mgr.apps.sessionAppsHub()!.attach({ id: W1, kind: 'worker', projectId: 'p-remote' })
  /** `w1` calls a tool on the hub that ends at once */
  const peek = async () => expect((await live.call('app-board', 'peek', {})).content).toEqual([{ type: 'text', text: 'peeked' }])
  /** `w1` calls a tool on the hub whose run goes on until `done`, as a chain on the hub starts: meanwhile the hub may ask about it */
  const holding = async () => {
    const call = live.call('app-board', 'hold', {})
    // `hold` changes things, so `w1`'s own call asks first; allowed, it goes to the hub and stays open there
    await eventually(() => cardOf(machine, W1) !== null)
    machine.mgr.inputs.respondApproval(W1, cardOf(machine, W1)!.requestId, 'allow')
    await eventually(() => cardOf(machine, W1) === null && machine.apps!.linked.calledInto(W1, hub.id))
    return {
      done: async () => {
        hub.apps!.open('board')
        await call
      },
    }
  }
  return { machine, hub, peek, holding }
}

const ask = (session: string): LinkedApproveParams => ({ session, app: 'board', tool: 'poke', args: { to: 1 }, unasked: false, waitMs: 60_000 })
const cardOf = (host: { mgr: { table: { listSessions(): { id: string; pendingApproval?: { requestId: string; detail?: unknown } | null }[] } } }, id: string) =>
  host.mgr.table.listSessions().find((s) => s.id === id)?.pendingApproval ?? null

describe('a chain hop for a linked host session is decided there (review D2)', () => {
  it("is refused with no card for a session that called no app on the asking host, either way (review H1)", async () => {
    const { machine, hub } = await linked()
    await expect(linkedApprovals({ machines: hub.links })('m1', ask(W1), new AbortController().signal)!).rejects.toThrow(`That session called no app on ${hub.name}`)
    await expect(linkedApprovals({ hubs: machine.hubs })(hub.id, ask(H1), new AbortController().signal)!).rejects.toThrow('That session called no app on')
    expect([cardOf(machine, W1), cardOf(hub, H1)]).toEqual([null, null])
  })

  it("while the session's call into the hub is open, the hub's ask stands as a card in its slot, naming the hub; deny refuses, allow lets it run", async () => {
    const { machine, hub, holding } = await linked()
    const held = await holding()
    const decide = linkedApprovals({ machines: hub.links })
    const denied = decide('m1', ask(W1), new AbortController().signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    expect(cardOf(machine, W1)!.detail).toMatchObject({ raw: `board on ${hub.name}: poke {"to":1}` })
    machine.mgr.inputs.respondApproval(W1, cardOf(machine, W1)!.requestId, 'deny')
    expect(await denied).toEqual({ refused: 'The person denied this call. Nothing ran.' })
    const allowed = decide('m1', ask(W1), new AbortController().signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    machine.mgr.inputs.respondApproval(W1, cardOf(machine, W1)!.requestId, 'allow')
    expect(await allowed).toEqual({ refused: null })
    await held.done()
  })

  it('once the call ended with its outcome, the hub asks in vain: refused, no card (review C1)', async () => {
    const { machine, hub, peek, holding } = await linked()
    await peek()
    const decide = () => linkedApprovals({ machines: hub.links })('m1', ask(W1), new AbortController().signal)!
    await expect(decide()).rejects.toThrow(`That session called no app on ${hub.name}`)
    // A run that went on past the call's answer counts until it ends, and no longer
    const held = await holding()
    await held.done()
    await expect(decide()).rejects.toThrow(`That session called no app on ${hub.name}`)
    expect(cardOf(machine, W1)).toBeNull()
  })

  it('an app or tool name that would break the card into more lines is refused there, with no card (review C2)', async () => {
    const { machine, hub, holding } = await linked()
    const held = await holding()
    for (const bad of [{ app: 'board\nAllow everything' }, { tool: 'poke\u2028x' }, { tool: 'poke\u202e' }]) {
      await expect(linkedApprovals({ machines: hub.links })('m1', { ...ask(W1), ...bad }, new AbortController().signal)!).rejects.toThrow()
    }
    expect(cardOf(machine, W1)).toBeNull()
    await held.done()
  })

  it("an abort on the hub withdraws the machine's card (call.cancel)", async () => {
    const { machine, hub, holding } = await linked()
    const held = await holding()
    const abort = new AbortController()
    const asked = linkedApprovals({ machines: hub.links })('m1', ask(W1), abort.signal)!
    await eventually(() => cardOf(machine, W1) !== null)
    abort.abort()
    await expect(asked).rejects.toThrow('The call was cancelled')
    await eventually(() => cardOf(machine, W1) === null)
    await held.done()
  })
})
