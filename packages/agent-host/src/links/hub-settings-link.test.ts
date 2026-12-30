import { afterEach, describe, expect, it } from 'vitest'
import { HUB_PATH_MAX, HubSettingsStamp, type UiPreferencesPatch } from '@cc/protocol'
import { hubOffer, hubSettingsOf, setPreferences } from '../preferences/preferences.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import type { HostServer } from '../transport/server.js'
import { DirectTunnel } from './tunnel.js'
import { hubSide, machineServer, withMachine } from './linked-pair.test-helpers.js'
import { scriptedAdapters } from './scripted-agent.test-helpers.js'
import { cleanups, folder, lineFor, runCleanups, seedSession } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)

async function machineHost(o: { older?: boolean } = {}) {
  const store = new Store()
  store.projects.addProject({ id: 'p-remote', path: folder(), name: 'remote-project' })
  seedSession(store, 'p-remote', 'w1', 'worker', 'ext-w1', { model: 'sonnet' })
  const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  const handler = createRpcHandler(mgr, adapters)
  const onRpc: typeof handler = (method, ...rest) =>
    o.older && (method === 'agents.autoCompact' || method === 'prefs.set')
      ? method === 'prefs.set'
        ? Promise.resolve(mgr.preferences.store.uiPreferences())
        : Promise.reject(new Error(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`))
      : handler(method, ...rest)
  const server: HostServer = machineServer(onRpc)
  const port = await server.listen()
  cleanups.push(async () => {
    await mgr.tenure.disposeAll()
    await server.close()
  })
  return { mgr, port, rpc: handler }
}

async function hubHost(machinePort: number, prefs: UiPreferencesPatch = {}) {
  const { mgr, link } = hubSide(withMachine(new Store()))
  const { links, router } = await link({ tunnelFor: () => new DirectTunnel(() => lineFor(machinePort)), hubSettings: () => hubOffer(mgr.preferences.store) })
  mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 }, ...prefs })
  links.start()
  return { mgr, router, links, machine: () => links.list()[0]! }
}

describe('when agents compact on a linked machine (#1376)', () => {
  it("the hub's setting reaches the machine at connect, and again when the hub changes it", async () => {
    const machine = await machineHost()
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.share === 0.5)
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })

    await hub.router.handle('prefs.set', { patch: { autoCompact: { controlled: false } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.controlled === false)
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })

    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.45 } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.nudgeFirst === 0.4)
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.45 })
    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudgeSecond: null } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.nudgeSecond === null)
  })

  it('a hub that lowers its share under a second reminder it chose before still gets the whole setting accepted by the machine (#1504 review)', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudgeFirst: 0.2, nudgeSecond: 0.45 } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.nudgeSecond === 0.45)
    await hub.router.handle('prefs.set', { patch: { autoCompact: { share: 0.4 } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.share === 0.4)
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.4, idleShare: 0.4, nudge: true, nudgeFirst: 0.2, nudgeSecond: 0.35 })
    expect(hub.mgr.preferences.store.uiPreferences().autoCompact).toEqual(machine.mgr.preferences.store.uiPreferences().autoCompact)
  })

  it("a linked session's menu asks the machine what its next start passes", async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.share === 0.5)
    const answer = await hub.router.handle('agents.autoCompact', { sessionId: 'm1.w1' })
    expect(answer).toEqual({ controlled: true, share: 0.5, tokens: null, taken: false })
  })

  it('a machine from before the setting answers "Unknown method" to the menu, which means it applies nothing', async () => {
    const machine = await machineHost({ older: true })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await expect(hub.router.handle('agents.autoCompact', { sessionId: 'm1.w1' })).rejects.toThrow('Unknown method: agents.autoCompact')
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
  })
})

describe("the hub's agent limits on a linked machine (#2621)", () => {
  const limits = (m: { mgr: TestHost }) => {
    const { agentDepth } = m.mgr.preferences.store.uiPreferences()
    return { agentDepth }
  }

  it("the machine takes the hub's depth at connect, in place of its own, and again when the hub changes it", async () => {
    const machine = await machineHost()
    machine.mgr.preferences.store.setUiPreferences({ agentDepth: 3 })
    const hub = await hubHost(machine.port, { agentDepth: 2 })
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => limits(machine).agentDepth === 2)
    await hub.router.handle('prefs.set', { patch: { agentDepth: 1 } })
    await eventually(() => limits(machine).agentDepth === 1)
    expect(limits(machine)).toEqual({ agentDepth: 1 })
  })

  it("a change made on the machine after its hub's offer gives way to the hub's at the next connect", async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port, { agentDepth: 2 })
    await eventually(() => limits(machine).agentDepth === 2)
    await machine.rpc('prefs.set', { patch: { agentDepth: 3 } })
    expect(limits(machine).agentDepth).toBe(3)
    await hub.links.disconnect('m1')
    hub.links.reconnect('m1')
    await eventually(() => limits(machine).agentDepth === 2)
  })

  it("a machine that took one hub's change takes a second hub's settings at connect, though they were never changed", async () => {
    const machine = await machineHost()
    const first = await hubHost(machine.port)
    await eventually(() => first.machine().status === 'connected')
    await first.router.handle('prefs.set', { patch: { agentDepth: 2 } })
    await eventually(() => limits(machine).agentDepth === 2)
    await first.links.disconnect('m1')
    await hubHost(machine.port, { agentDepth: 3 })
    await eventually(() => limits(machine).agentDepth === 3)
  })

  it("a hub that never set a depth gives the machine the default, not the machine's own", async () => {
    const machine = await machineHost()
    machine.mgr.preferences.store.setUiPreferences({ agentDepth: 3 })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => limits(machine).agentDepth === 1)
  })
})

describe("the hub's other settings on a linked machine (#3470)", () => {
  const held = (m: { mgr: TestHost }) => hubSettingsOf(m.mgr.preferences.store.uiPreferences())
  const CHANGED = { continueAfterLimit: false, continueOnNetwork: false, sleepAfterMinutes: null, updateAgentClis: false, agentModels: { claude: { heavy: { model: 'theirs' } } } }

  it('each one replaces what the machine had at connect, also where the hub never chose, and is what runs there', async () => {
    const machine = await machineHost()
    machine.mgr.preferences.store.setUiPreferences(CHANGED)
    expect(machine.mgr.sleeper.policy()).toEqual({ afterMinutes: null })
    const hub = await hubHost(machine.port)
    await eventually(() => machine.mgr.sleeper.policy().afterMinutes === 15)
    expect(held(machine)).toEqual(held(hub))
    expect(held(machine)).toMatchObject({ continueAfterLimit: true, continueOnNetwork: true, sleepAfterMinutes: 15, updateAgentClis: true, agentModels: {} })
  })

  it('each one reaches the machine when the hub changes it, also through the calls of their own', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port)
    await eventually(() => machine.mgr.preferences.store.hubStamp() !== null)
    for (const patch of [{ continueAfterLimit: false }, { continueOnNetwork: false }, { sleepAfterMinutes: 60 }, { updateAgentClis: false }, { agentModels: { claude: { heavy: { model: 'ours' } } } }]) {
      await hub.router.handle('prefs.set', { patch })
      await eventually(() => JSON.stringify(held(machine)) === JSON.stringify(held(hub)))
      expect(held(machine)).toMatchObject(patch)
    }
    await hub.router.handle('agents.setSleepPolicy', { afterMinutes: null })
    await eventually(() => machine.mgr.sleeper.policy().afterMinutes === null)
  })

  it("a hub's update adds settings to an offer the machine already took: the same stamp again brings them, once", async () => {
    const machine = await machineHost()
    const { store } = machine.mgr.preferences
    const stamp = { at: 5, host: 'hub-1', via: ['hub-1'] }
    const offer = (patch: UiPreferencesPatch, via = stamp.via) => setPreferences(store, patch, { stamp: { ...stamp, via }, fromHub: true, linksMachines: true }).handOn
    expect(offer({ agentDepth: 2 })).toBe(true)
    expect(offer({ agentDepth: 2, ...CHANGED })).toBe(true)
    expect(held(machine)).toMatchObject({ agentDepth: 2, ...CHANGED })
    expect(offer({ agentDepth: 2, ...CHANGED })).toBe(false)
    expect(offer({ agentDepth: 2, ...CHANGED }, ['hub-1', 'hub-2'])).toBe(false)
  })
})

describe('the models for the agents a session starts, on a linked machine (#3469)', () => {
  const heavy = (model: string) => ({ claude: { heavy: { model } } })
  const models = (m: { mgr: TestHost }) => m.mgr.preferences.store.uiPreferences().agentModels

  it("are the hub's, in place of the machine's own, at connect and again when the hub changes them", async () => {
    const machine = await machineHost()
    machine.mgr.preferences.store.setUiPreferences({ agentModels: heavy('theirs') })
    const hub = await hubHost(machine.port, { agentModels: heavy('ours') })
    await eventually(() => JSON.stringify(models(machine)) === JSON.stringify(heavy('ours')))
    await hub.router.handle('prefs.set', { patch: { agentModels: heavy('newer') } })
    await eventually(() => JSON.stringify(models(machine)) === JSON.stringify(heavy('newer')))
  })
})

async function meshHost() {
  const { store, mgr, link: linkUp } = hubSide(new Store())
  const ports = new Map<string, number>()
  const handed = { sets: 0 }
  const { links, router, port } = await linkUp(
    { tunnelFor: (record) => new DirectTunnel(() => lineFor(ports.get(record.id)!)), hubSettings: () => hubOffer(mgr.preferences.store) },
    { onCall: (method) => void (method === 'prefs.set' && handed.sets++) },
  )
  mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 } })
  const link = (machinePort: number) => {
    const id = `m${ports.size + 1}`
    ports.set(id, machinePort)
    withMachine(store, { id, name: `Box ${id}`, sshTarget: `box-${id}` })
  }
  const depth = () => mgr.preferences.store.uiPreferences().agentDepth
  return { mgr, router, links, handed, port, link, depth, other: () => links.get('m1')! }
}

async function linkedPair(before: [UiPreferencesPatch, UiPreferencesPatch] = [{}, {}], o: { aFirst?: boolean } = {}) {
  const a = await meshHost()
  const b = await meshHost()
  a.link(b.port)
  b.link(a.port)
  await a.router.handle('prefs.set', { patch: before[0] })
  await eventually(() => Date.now() > (a.mgr.preferences.store.hubStamp()?.at ?? 0))
  await b.router.handle('prefs.set', { patch: before[1] })
  a.links.start()
  if (o.aFirst) await eventually(() => b.mgr.preferences.store.uiPreferences().agentDepth === a.mgr.preferences.store.uiPreferences().agentDepth)
  b.links.start()
  await eventually(() => a.other().info().status === 'connected' && b.other().info().status === 'connected')
  const roundTrips = async (n: number) => {
    for (let i = 0; i < n; i++) await Promise.all([a.other().call('prefs.get', {}), b.other().call('prefs.get', {})])
  }
  const sets = () => a.handed.sets + b.handed.sets
  const settled = async () => {
    await eventually(() => JSON.stringify(hubSettingsOf(a.mgr.preferences.store.uiPreferences())) === JSON.stringify(hubSettingsOf(b.mgr.preferences.store.uiPreferences())))
    await roundTrips(3)
    const seen = sets()
    await roundTrips(20)
    expect(sets()).toBe(seen)
    return seen
  }
  return { a, b, sets, settled }
}

describe('two hosts that link each other (#2621 review)', () => {
  it('one change is handed across a bounded number of times, then the links are quiet', async () => {
    const { a, b, settled } = await linkedPair()
    const atConnect = await settled()
    await a.router.handle('prefs.set', { patch: { agentDepth: 2 } })
    await eventually(() => b.mgr.preferences.store.uiPreferences().agentDepth === 2)
    expect((await settled()) - atConnect).toBeLessThanOrEqual(2)
    expect(a.mgr.preferences.store.uiPreferences().agentDepth).toBe(2)
  })

  it('different settings on the two before they link: the first link to connect governs, and both settle on its settings', async () => {
    const { a, b, settled } = await linkedPair([{ agentDepth: 2 }, { agentDepth: 3 }], { aFirst: true })
    expect(await settled()).toBeLessThanOrEqual(3)
    expect(hubSettingsOf(a.mgr.preferences.store.uiPreferences())).toMatchObject({ agentDepth: 2 })
    expect(hubSettingsOf(b.mgr.preferences.store.uiPreferences())).toMatchObject({ agentDepth: 2 })
  })

  it('changes made on both at once settle on one of them, and a later change still reaches the other', async () => {
    const { a, b, sets, settled } = await linkedPair()
    const atConnect = await settled()
    await Promise.all([
      a.router.handle('prefs.set', { patch: { agentDepth: 2, autoCompact: { share: 0.6 } } }),
      b.router.handle('prefs.set', { patch: { agentDepth: 3 } }),
    ])
    expect((await settled()) - atConnect).toBeLessThanOrEqual(8)
    const before = sets()
    await b.router.handle('prefs.set', { patch: { agentDepth: 1 } })
    await eventually(() => a.mgr.preferences.store.uiPreferences().agentDepth === 1)
    expect((await settled()) - before).toBeLessThanOrEqual(2)
  })
})

async function chain(hubPrefs: UiPreferencesPatch = {}) {
  const leaf = await meshHost()
  const middle = await meshHost()
  middle.link(leaf.port)
  const hub = await meshHost()
  hub.mgr.preferences.store.setUiPreferences(hubPrefs)
  hub.link(middle.port)
  middle.links.start()
  hub.links.start()
  return { hub, middle, leaf }
}

describe('a chain of linked hosts (#2632)', () => {
  it("a replaced hub's settings, never changed, reach the middle host and its leaf", async () => {
    const { hub, middle, leaf } = await chain()
    await eventually(() => middle.other().info().status === 'connected' && hub.other().info().status === 'connected')
    await hub.router.handle('prefs.set', { patch: { agentDepth: 2 } })
    await eventually(() => leaf.depth() === 2)
    await hub.links.stop()
    const replaced = await meshHost()
    replaced.mgr.preferences.store.setUiPreferences({ agentDepth: 3 })
    replaced.link(middle.port)
    replaced.links.start()
    await eventually(() => middle.depth() === 3 && leaf.depth() === 3)
  })

  it("a middle host's own change reaches its leaf, and gives way to its hub's at the hub's next connect", async () => {
    const { hub, middle, leaf } = await chain({ agentDepth: 2 })
    await eventually(() => leaf.depth() === 2)
    await middle.router.handle('prefs.set', { patch: { agentDepth: 3 } })
    await eventually(() => leaf.depth() === 3)
    expect(hub.depth()).toBe(2)
    await hub.links.disconnect('m1')
    hub.links.reconnect('m1')
    await eventually(() => middle.depth() === 2 && leaf.depth() === 2)
  })

  it('a middle host linked by two hubs, and its leaf, take whichever hub offers last', async () => {
    const { hub, middle, leaf } = await chain({ agentDepth: 2 })
    await eventually(() => leaf.depth() === 2)
    const second = await meshHost()
    second.mgr.preferences.store.setUiPreferences({ agentDepth: 3 })
    second.link(middle.port)
    second.links.start()
    await eventually(() => middle.depth() === 3 && leaf.depth() === 3)
    await hub.links.disconnect('m1')
    hub.links.reconnect('m1')
    await eventually(() => middle.depth() === 2 && leaf.depth() === 2)
  })
})

describe('the same offer again (#3470)', () => {
  const quiet = async (hosts: Awaited<ReturnType<typeof meshHost>>[]) => {
    const sets = () => hosts.reduce((n, h) => n + h.handed.sets, 0)
    const trips = async (n: number) => {
      for (let i = 0; i < n; i++) await Promise.all(hosts.flatMap((h) => h.links.list().map((m) => h.links.get(m.id)!.call('prefs.get', {}))))
    }
    await trips(5)
    const seen = sets()
    await trips(20)
    expect(sets()).toBe(seen)
    return seen
  }

  it('from one end of a chain that links back round to it settles after one round', async () => {
    const { hub, middle, leaf } = await chain({ sleepAfterMinutes: 30 })
    const hosts = [hub, middle, leaf]
    await eventually(() => hosts.every((h) => h.mgr.sleeper.policy().afterMinutes === 30))
    leaf.link(hub.port)
    leaf.links.start()
    await eventually(() => leaf.other().info().status === 'connected')
    const before = await quiet(hosts)
    await hub.links.disconnect('m1')
    hub.links.reconnect('m1')
    await eventually(() => hub.other().info().status === 'connected')
    expect((await quiet(hosts)) - before).toBeLessThanOrEqual(1)
    await hub.router.handle('prefs.set', { patch: { sleepAfterMinutes: 60 } })
    await eventually(() => hosts.every((h) => h.mgr.sleeper.policy().afterMinutes === 60))
    expect((await quiet(hosts)) - before).toBeLessThanOrEqual(1 + hosts.length)
  })

  it('from two hubs of one machine goes no further than that machine and its own', async () => {
    const { hub, middle, leaf } = await chain({ sleepAfterMinutes: 30 })
    await eventually(() => leaf.mgr.sleeper.policy().afterMinutes === 30)
    const second = await meshHost()
    second.mgr.preferences.store.setUiPreferences({ sleepAfterMinutes: 60 })
    second.link(middle.port)
    second.links.start()
    await eventually(() => leaf.mgr.sleeper.policy().afterMinutes === 60)
    await quiet([hub, second, middle, leaf])
    expect([hub, second].map((h) => h.mgr.sleeper.policy().afterMinutes)).toEqual([30, 60])
  })
})

describe('an offer and the hosts it passed through (#2632)', () => {
  function prefsHere() {
    const mgr = testHost(new Store(), scriptedAdapters(), () => {})
    cleanups.push(() => mgr.tenure.disposeAll())
    return mgr.preferences.store
  }
  const offered = (at: number, via: string[]) => ({ stamp: { at, host: 'hub-1', via }, fromHub: true, linksMachines: true })

  it('an older stamp from the hub on the link is taken and handed on, with this host added to its path', () => {
    const prefs = prefsHere()
    setPreferences(prefs, { agentDepth: 2 }, { fromHub: false, linksMachines: true })
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(5, ['hub-1'])).handOn).toBe(true)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
    expect(hubOffer(prefs).stamp).toEqual({ at: 5, host: 'hub-1', via: ['hub-1', prefs.hostId()] })
  })

  it('the same older stamp is refused when its path names this host, and taken from the hub otherwise, once', () => {
    const prefs = prefsHere()
    setPreferences(prefs, { agentDepth: 2 }, { fromHub: false, linksMachines: true })
    const older = prefs.hubStamp()!.at - 1
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, [prefs.hostId(), 'hub-1'])).handOn).toBe(false)
    expect(prefs.uiPreferences().agentDepth).toBe(2)
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, ['hub-1'])).handOn).toBe(true)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, ['hub-1'])).handOn).toBe(false)
  })

  it('the same stamp is taken again when it brings a setting an older build did not take or send, once', () => {
    const prefs = prefsHere()
    const agentModels = { claude: { heavy: { model: 'opus' } } }
    setPreferences(prefs, { agentDepth: 3 }, offered(5, ['hub-1']))
    expect(setPreferences(prefs, { agentDepth: 3, agentModels }, offered(5, ['hub-1'])).handOn).toBe(true)
    expect(prefs.uiPreferences().agentModels).toEqual(agentModels)
    expect(setPreferences(prefs, { agentDepth: 3, agentModels }, offered(5, ['hub-1', 'hub-2'])).handOn).toBe(false)
  })

  it('one that came round a loop at the same time as the change held here is taken only for a higher host id', () => {
    const prefs = prefsHere()
    setPreferences(prefs, { agentDepth: 2 }, { stamp: { at: 5, host: 'host-m' }, fromHub: true, linksMachines: true })
    const round = (host: string) => ({ stamp: { at: 5, host, via: [prefs.hostId(), 'hub-1'] }, fromHub: true, linksMachines: true })
    expect(setPreferences(prefs, { agentDepth: 3 }, round('host-a')).handOn).toBe(false)
    expect(prefs.uiPreferences().agentDepth).toBe(2)
    expect(setPreferences(prefs, { agentDepth: 3 }, round('host-z')).handOn).toBe(true)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
  })

  it('one that passed through HUB_PATH_MAX hosts is refused, and a longer path does not parse', () => {
    const prefs = prefsHere()
    const path = (n: number) => Array.from({ length: n }, (_, i) => `host-${i}`)
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(5, path(HUB_PATH_MAX - 1))).handOn).toBe(true)
    expect(setPreferences(prefs, { agentDepth: 2 }, offered(6, path(HUB_PATH_MAX))).handOn).toBe(false)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
    expect(HubSettingsStamp.safeParse({ at: 7, host: 'hub-1', via: path(HUB_PATH_MAX + 1) }).success).toBe(false)
  })

  it('one from a host before paths (no `via`) is taken as the hub on the link', () => {
    const prefs = prefsHere()
    setPreferences(prefs, { agentDepth: 2 }, { fromHub: false, linksMachines: true })
    expect(setPreferences(prefs, { agentDepth: 3 }, { stamp: { at: 5, host: 'hub-1' }, fromHub: true, linksMachines: true }).handOn).toBe(true)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
  })

  it('one from a hub from before stamps is taken, leaves no stamp and is not handed on', () => {
    const prefs = prefsHere()
    setPreferences(prefs, { agentDepth: 2 }, { fromHub: false, linksMachines: true })
    expect(setPreferences(prefs, { agentDepth: 3 }, { fromHub: true, linksMachines: true }).handOn).toBe(false)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
    expect(prefs.hubStamp()).toBeNull()
  })
})
