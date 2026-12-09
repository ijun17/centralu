/** `LinkPort` (link-port.ts): one suite, run on a linked machine of the real two-host world and on a fake one */
import { afterEach, describe, expect, it } from 'vitest'
import { isObj } from '../kernel/json-value.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { linkPort, type LinkPort } from './link-port.js'
import { runCleanups } from './links-world.test-helpers.js'
import { Qualifier } from './qualifier.js'
import { hubHost, machineHost, W1 } from './reverse-link.test-helpers.js'
import type { RoutedMachine, RpcHandler } from './router.js'

afterEach(runCleanups)

/** A world the suite runs on: the port, the machine it links, a session there by its qualified id, and that session's name there */
type World = { port: LinkPort; machine: string; session: string; nameThere: () => Promise<string | undefined> }

/** One machine `m1` whose session `w1` the router renames, as a hub's router would on the machine */
function fake(reachable = true): World & { tried: string[] } {
  const names = new Map([['w1', 'w1']])
  const tried: string[] = []
  const m1: RoutedMachine = {
    id: 'm1',
    name: 'Laptop',
    q: new Qualifier('m1', 1),
    reachable,
    call: async (method) => (method === 'host.sessions' ? [...names].map(([sessionId, name]) => ({ sessionId, name })) : null),
    lastKnown: () => null,
    observe: () => {},
    hides: () => false,
    reachForCall: async () => void tried.push('m1'),
  }
  const route: RpcHandler = async (method, params) => {
    if (method === 'sessions.rename' && isObj(params) && typeof params.sessionId === 'string' && typeof params.name === 'string') names.set(params.sessionId.slice('m1.'.length), params.name)
    return { ok: true }
  }
  return { port: linkPort(() => [m1], route), machine: 'm1', session: 'm1.w1', nameThere: async () => names.get('w1'), tried }
}

/** The hub of the real two-host world, linked to its machine, and the machine's session `w1` */
async function real(): Promise<World> {
  const machine = await machineHost({ sessions: ['w1'] })
  const hub = await hubHost(machine.port)
  await eventually(() => hub.machine().status === 'connected')
  const id = hub.machine().id
  const port = linkPort(() => hub.links.all(), (method, params) => hub.router.handle(method, params))
  return { port, machine: id, session: `${id}.${W1}`, nameThere: async () => machine.mgr.table.sessionInfo(W1)?.name }
}

describe.each([
  ['a fake machine', async () => fake()],
  ['the real two-host world', real],
])('LinkPort on %s', (_, world) => {
  it('mirrors the machine, and reads it in its own terms', async () => {
    const w = await world()
    const [m] = w.port.mirror()
    expect(m).toMatchObject({ id: w.machine, reachable: true })
    const rows = await m!.ask('host.sessions', {})
    expect(Array.isArray(rows) && rows.some((s) => isObj(s) && s.sessionId === w.session.slice(w.machine.length + 1))).toBe(true)
  })

  it('reaches the machine a machine id or a qualified id names, and none for another id', async () => {
    const w = await world()
    expect(await w.port.reach(w.machine)).toMatchObject({ machine: { id: w.machine } })
    expect(await w.port.reach(w.session)).toMatchObject({ machine: { id: w.machine } })
    expect(await w.port.reach('nowhere')).toBeNull()
    expect(await w.port.reach(W1)).toBeNull()
  })

  it('acts through the router, on the machine the ids name', async () => {
    const w = await world()
    await w.port.call('sessions.rename', { sessionId: w.session, name: 'renamed' })
    await eventually(async () => (await w.nameThere()) === 'renamed')
  })
})

describe('LinkPort on a machine that is down', () => {
  it('tries it once, then answers it away', async () => {
    const w = fake(false)
    expect(await w.port.reach('m1.w1')).toMatchObject({ away: { fact: 'away', computer: 'Laptop' } })
    expect(w.tried).toEqual(['m1'])
  })
})
