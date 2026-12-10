import { afterEach, describe, expect, it } from 'vitest'
import { APP_VERSION, HUB_PATH_MAX, HubSettingsStamp, PROTOCOL_VERSION, type UiPreferencesPatch } from '@cc/protocol'
import { hubOffer, hubSettingsOf, setPreferences } from '../preferences/preferences.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { METHOD_RIGHTS, ROUTES, createRpcHandler } from '../rpc.js'
import { HostServer } from '../transport/server.js'
import { Links } from '../machines/machines.test-helpers.js'
import { Router } from './router.js'
import { DirectTunnel } from './tunnel.js'
import { storeMirror, storeRegistry } from './stored.js'
import { scriptedAdapters } from './scripted-agent.test-helpers.js'
import { TOKEN, cleanups, folder, lineFor, nothingOwed, runCleanups, seedSession } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { MAIL_SWITCH } from '../mail/mail.test-helpers.js'

/**
 * The agent settings a hub governs on a linked machine (`HUB_SETTINGS`): when agents compact (#1376) and the agent depth (#2621).
 * The person's settings live on the hub, a machine starts and judges its own sessions from its own preferences, so the hub
 * tells every machine its settings at connect and when they change, and a session's menu asks the machine what its next start passes. Real hosts in one process, as reverse-asks.test.ts has them.
 */
afterEach(runCleanups)

/** The machine, optionally as a build from before the setting answers it */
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
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc, build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: APP_VERSION } })
  const port = await server.listen()
  cleanups.push(async () => {
    await mgr.tenure.disposeAll()
    await server.close()
  })
  return { mgr, port, rpc: handler }
}

/** The hub, with its compaction share at 0.5 and `prefs` set before it links the machine */
async function hubHost(machinePort: number, prefs: UiPreferencesPatch = {}) {
  const store = new Store()
  const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  const registry = storeRegistry(store)
  registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  const links = new Links({
    mailSwitch: MAIL_SWITCH,
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => {
      server.broadcast(e)
      mgr.remote.linkedHost.observeLinked(e)
    },
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    ...nothingOwed(),
    registry,
    tunnelFor: () => new DirectTunnel(() => lineFor(machinePort)),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    hubSettings: () => hubOffer(mgr.preferences.store),
  })
  const router = new Router({ routes: ROUTES, local: createRpcHandler(mgr, adapters, { machines: links }), machines: () => links.all() })
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: router.handle })
  await server.listen()
  mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 }, ...prefs })
  links.start()
  cleanups.push(async () => {
    await links.stop()
    await mgr.tenure.disposeAll()
    await server.close()
  })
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

    // The person turns Centralu's control off on the hub: the machine hands control back too
    await hub.router.handle('prefs.set', { patch: { autoCompact: { controlled: false } } })
    await eventually(() => machine.mgr.preferences.store.uiPreferences().autoCompact?.controlled === false)
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })

    // The notices' settings are the hub's too (#1492), also the one that follows the share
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
    // The share alone moves under the second one: the hub takes the second down with it, and the machine takes all of it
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
    // The machine has read no window of this model yet: it passes nothing, and says so
    expect(answer).toEqual({ controlled: true, share: 0.5, tokens: null })
  })

  it('a machine from before the setting answers "Unknown method" to the menu, which means it applies nothing', async () => {
    const machine = await machineHost({ older: true })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await expect(hub.router.handle('agents.autoCompact', { sessionId: 'm1.w1' })).rejects.toThrow('Unknown method: agents.autoCompact')
    expect(machine.mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
  })
})

/** How deep agents may start agents (#2621): a machine judges its sessions' starts by its own preferences */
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
    // A replaced computer or a reset data folder: its settings carry no stamp, and are offered at time 0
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

/** A host that links the machines at the ports given to `link` before `links.start()`, and may be linked itself, counting the settings it is handed */
async function meshHost() {
  const store = new Store()
  const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  const registry = storeRegistry(store)
  const ports = new Map<string, number>()
  const links = new Links({
    mailSwitch: MAIL_SWITCH,
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => server.broadcast(e),
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    ...nothingOwed(),
    registry,
    tunnelFor: (record) => new DirectTunnel(() => lineFor(ports.get(record.id)!)),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    hubSettings: () => hubOffer(mgr.preferences.store),
  })
  const router = new Router({ routes: ROUTES, local: createRpcHandler(mgr, adapters, { machines: links }), machines: () => links.all() })
  const handed = { sets: 0 }
  const onRpc: typeof router.handle = (method, ...rest) => {
    if (method === 'prefs.set') handed.sets++
    return router.handle(method, ...rest)
  }
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc, build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: APP_VERSION } })
  const port = await server.listen()
  mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 } })
  cleanups.push(async () => {
    await links.stop()
    await mgr.tenure.disposeAll()
    await server.close()
  })
  const link = (machinePort: number) => {
    const id = `m${ports.size + 1}`
    ports.set(id, machinePort)
    registry.add({ id, name: `Box ${id}`, sshTarget: `box-${id}`, remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  }
  const depth = () => mgr.preferences.store.uiPreferences().agentDepth
  return { mgr, router, links, handed, port, link, depth, other: () => links.get('m1')! }
}

/** Two hosts that link each other, each with `before` made there before they link; `aFirst`: b's link starts once a's has governed b */
async function linkedPair(before: [UiPreferencesPatch, UiPreferencesPatch] = [{}, {}], o: { aFirst?: boolean } = {}) {
  const a = await meshHost()
  const b = await meshHost()
  a.link(b.port)
  b.link(a.port)
  // Before their links start, as in a host's boot: b's is the later change, its time past a's
  await a.router.handle('prefs.set', { patch: before[0] })
  await eventually(() => Date.now() > (a.mgr.preferences.store.hubStamp()?.at ?? 0))
  await b.router.handle('prefs.set', { patch: before[1] })
  a.links.start()
  if (o.aFirst) await eventually(() => b.mgr.preferences.store.uiPreferences().agentDepth === a.mgr.preferences.store.uiPreferences().agentDepth)
  b.links.start()
  await eventually(() => a.other().info().status === 'connected' && b.other().info().status === 'connected')
  // Calls over a link arrive in order: a round trip each way lets every offer already sent arrive first
  const roundTrips = async (n: number) => {
    for (let i = 0; i < n; i++) await Promise.all([a.other().call('prefs.get', {}), b.other().call('prefs.get', {})])
  }
  const sets = () => a.handed.sets + b.handed.sets
  /** Settled: the same settings on both, and no set crosses in 20 more round trips each way */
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
    // b's is the later change, yet a's link connects first: a is b's hub, and b's settings give way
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

/** hub → middle → leaf, each linking the next; the hub's settings are set before it links */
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
    // A replaced computer or a reset data folder: its settings carry no stamp, and are offered at time 0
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

describe('an offer and the hosts it passed through (#2632)', () => {
  /** The preferences of a host that links machines, as `prefs.set` sees them */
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
    // Come round a loop of links: older than the change held here, so refused
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, [prefs.hostId(), 'hub-1'])).handOn).toBe(false)
    expect(prefs.uiPreferences().agentDepth).toBe(2)
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, ['hub-1'])).handOn).toBe(true)
    expect(prefs.uiPreferences().agentDepth).toBe(3)
    // The stamp held here, offered again, goes no further
    expect(setPreferences(prefs, { agentDepth: 3 }, offered(older, ['hub-1'])).handOn).toBe(false)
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
