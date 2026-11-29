import { afterEach, describe, expect, it } from 'vitest'
import { APP_VERSION, PROTOCOL_VERSION, type UiPreferencesPatch } from '@cc/protocol'
import { hubSettingsOf } from './hub-settings.js'
import { Store } from '../dev-services/store.js'
import { SessionManager } from '../sessions/manager.js'
import { createRpcHandler } from '../rpc.js'
import { HostServer } from '../transport/server.js'
import { Links } from './links.js'
import { Router } from './router.js'
import { DirectTunnel } from './tunnel.js'
import { storeMirror, storeRegistry } from './stored.js'
import { scriptedAdapters } from './scripted-agent.test-helpers.js'
import { TOKEN, cleanups, folder, lineFor, nothingOwed, runCleanups, seedSession } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * The agent settings a hub governs on a linked machine (`HUB_SETTINGS`): when agents compact (#1376), depth and ceiling (#2621).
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
  const mgr = new SessionManager(store, adapters, (e) => server.broadcast(e))
  const handler = createRpcHandler(mgr, adapters)
  const onRpc: typeof handler = (method, ...rest) =>
    o.older && (method === 'agents.autoCompact' || method === 'prefs.set')
      ? method === 'prefs.set'
        ? Promise.resolve(mgr.prefs.uiPreferences())
        : Promise.reject(new Error(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`))
      : handler(method, ...rest)
  const server: HostServer = new HostServer({ port: 0, token: TOKEN, onRpc, build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: APP_VERSION } })
  const port = await server.listen()
  cleanups.push(async () => {
    await mgr.tenure.disposeAll()
    await server.close()
  })
  return { mgr, port }
}

/** The hub, with its compaction share at 0.5 and `prefs` set before it links the machine */
async function hubHost(machinePort: number, prefs: UiPreferencesPatch = {}) {
  const store = new Store()
  const adapters = scriptedAdapters()
  const mgr = new SessionManager(store, adapters, (e) => server.broadcast(e))
  const registry = storeRegistry(store)
  registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  const links = new Links({
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => {
      server.broadcast(e)
      mgr.linkedHost.observeLinked(e)
    },
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    ...nothingOwed(),
    registry,
    tunnelFor: () => new DirectTunnel(() => lineFor(machinePort)),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    hubSettings: () => hubSettingsOf(mgr.prefs.uiPreferences()),
  })
  const router = new Router({ local: createRpcHandler(mgr, adapters, { machines: links }), machines: () => links.all() })
  const server: HostServer = new HostServer({ port: 0, token: TOKEN, onRpc: router.handle })
  await server.listen()
  mgr.prefs.setUiPreferences({ autoCompact: { share: 0.5 }, ...prefs })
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
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toBeUndefined()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.share === 0.5)
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })

    // The person turns Centralu's control off on the hub: the machine hands control back too
    await hub.router.handle('prefs.set', { patch: { autoCompact: { controlled: false } } })
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.controlled === false)
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })

    // The notices' settings are the hub's too (#1492), also the one that follows the share
    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.45 } } })
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.nudgeFirst === 0.4)
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.45 })
    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudgeSecond: null } } })
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.nudgeSecond === null)
  })

  it('a hub that lowers its share under a second reminder it chose before still gets the whole setting accepted by the machine (#1504 review)', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await hub.router.handle('prefs.set', { patch: { autoCompact: { nudgeFirst: 0.2, nudgeSecond: 0.45 } } })
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.nudgeSecond === 0.45)
    // The share alone moves under the second one: the hub takes the second down with it, and the machine takes all of it
    await hub.router.handle('prefs.set', { patch: { autoCompact: { share: 0.4 } } })
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.share === 0.4)
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.4, idleShare: 0.4, nudge: true, nudgeFirst: 0.2, nudgeSecond: 0.35 })
    expect(hub.mgr.prefs.uiPreferences().autoCompact).toEqual(machine.mgr.prefs.uiPreferences().autoCompact)
  })

  it("a linked session's menu asks the machine what its next start passes", async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => machine.mgr.prefs.uiPreferences().autoCompact?.share === 0.5)
    const answer = await hub.router.handle('agents.autoCompact', { sessionId: 'm1.w1' })
    // The machine has read no window of this model yet: it passes nothing, and says so
    expect(answer).toEqual({ controlled: true, share: 0.5, tokens: null })
  })

  it('a machine from before the setting answers "Unknown method" to the menu, which means it applies nothing', async () => {
    const machine = await machineHost({ older: true })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await expect(hub.router.handle('agents.autoCompact', { sessionId: 'm1.w1' })).rejects.toThrow('Unknown method: agents.autoCompact')
    expect(machine.mgr.prefs.uiPreferences().autoCompact).toBeUndefined()
  })
})

/** How deep agents may start agents and how many run per project (#2621): a machine judges its sessions' starts by its own preferences */
describe("the hub's agent limits on a linked machine (#2621)", () => {
  const limits = (m: { mgr: SessionManager }) => {
    const { agentDepth, agentCeiling } = m.mgr.prefs.uiPreferences()
    return { agentDepth, agentCeiling }
  }

  it("the machine takes the hub's depth and ceiling at connect, in place of its own, and again when the hub changes them", async () => {
    const machine = await machineHost()
    machine.mgr.prefs.setUiPreferences({ agentDepth: 3, agentCeiling: 2 })
    const hub = await hubHost(machine.port, { agentDepth: 2 })
    await eventually(() => hub.machine().status === 'connected')
    // The hub's ceiling is its default (by preset), sent as such: the machine's own 2 does not stay
    await eventually(() => limits(machine).agentDepth === 2)
    expect(limits(machine)).toEqual({ agentDepth: 2, agentCeiling: null })

    await hub.router.handle('prefs.set', { patch: { agentCeiling: 5 } })
    await eventually(() => limits(machine).agentCeiling === 5)
    await hub.router.handle('prefs.set', { patch: { agentDepth: 1 } })
    await eventually(() => limits(machine).agentDepth === 1)
    expect(limits(machine)).toEqual({ agentDepth: 1, agentCeiling: 5 })
  })

  it("a hub that never set a depth gives the machine the default, not the machine's own", async () => {
    const machine = await machineHost()
    machine.mgr.prefs.setUiPreferences({ agentDepth: 3 })
    const hub = await hubHost(machine.port)
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => limits(machine).agentDepth === 1)
  })
})

/** A host that links the other and is linked by it, as `hubHost` and `machineHost` in one, counting the settings it is handed */
async function twoWayHost() {
  const store = new Store()
  const adapters = scriptedAdapters()
  const mgr = new SessionManager(store, adapters, (e) => server.broadcast(e))
  const registry = storeRegistry(store)
  registry.add({ id: 'm1', name: 'Other box', sshTarget: 'other', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  const peer = { port: 0 }
  const links = new Links({
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => server.broadcast(e),
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    ...nothingOwed(),
    registry,
    tunnelFor: () => new DirectTunnel(() => lineFor(peer.port)),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    hubSettings: () => hubSettingsOf(mgr.prefs.uiPreferences()),
  })
  const router = new Router({ local: createRpcHandler(mgr, adapters, { machines: links }), machines: () => links.all() })
  const handed = { sets: 0 }
  const onRpc: typeof router.handle = (method, ...rest) => {
    if (method === 'prefs.set') handed.sets++
    return router.handle(method, ...rest)
  }
  const server: HostServer = new HostServer({ port: 0, token: TOKEN, onRpc, build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: APP_VERSION } })
  const port = await server.listen()
  mgr.prefs.setUiPreferences({ autoCompact: { share: 0.5 } })
  cleanups.push(async () => {
    await links.stop()
    await mgr.tenure.disposeAll()
    await server.close()
  })
  return { mgr, router, links, handed, port, peer, other: () => links.get('m1')! }
}

describe('two hosts that link each other (#2621 review)', () => {
  it('one change is handed across a bounded number of times, then the links are quiet', async () => {
    const a = await twoWayHost()
    const b = await twoWayHost()
    a.peer.port = b.port
    b.peer.port = a.port
    a.links.start()
    b.links.start()
    await eventually(() => a.other().info().status === 'connected' && b.other().info().status === 'connected')

    await a.router.handle('prefs.set', { patch: { agentDepth: 2 } })
    await eventually(() => b.mgr.prefs.uiPreferences().agentDepth === 2)
    // Calls over a link arrive in order: a round trip each way lets every offer already sent arrive first
    const roundTrips = async (n: number) => {
      for (let i = 0; i < n; i++) await Promise.all([a.other().call('prefs.get', {}), b.other().call('prefs.get', {})])
    }
    await roundTrips(3)
    const settled = a.handed.sets + b.handed.sets
    expect(settled).toBeLessThanOrEqual(6)
    await roundTrips(20)
    expect(a.handed.sets + b.handed.sets).toBe(settled)
    expect(a.mgr.prefs.uiPreferences().agentDepth).toBe(2)
  })
})
