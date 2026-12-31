import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_VERSION } from '@cc/protocol'
import { eventually } from '../../../../../tooling/test-timing.js'
import { linkedHost } from '../../assembly.test-helpers.js'
import { Store } from '../../dev-services/store.js'
import { machineServer, ui, withMachine } from '../../links/linked-pair.test-helpers.js'
import { authTo, cleanups, folder, lineFor, runCleanups, TOKEN } from '../../links/links-world.test-helpers.js'
import { SshTunnel } from '../../links/tunnel.js'
import { FakeAdapter } from '../../sessions/manager.test-helpers.js'
import type { HostServer } from '../../transport/server.js'
import { LEASE_GRACE_MS, ViewHost } from '../views/view-host.js'

const BOARD = { appId: 'board', projectId: 'm1.p1', lease: true }

let store: Store
let there: ViewHost
let remote: HostServer
let remotePort = 0
let beforeOpened: () => Promise<void>

const opened = (instanceId: string) => ({ instanceId, tool: 'home', resourceUri: 'ui://board/main', toolInput: {}, toolResult: { content: [] }, runId: 'r' })
const openThere = () => there.list().map((v) => `m1.${v.id}`)

async function remoteUp() {
  remote = machineServer(
    async (method, params) => {
      const p = params as { appId: string; projectId: string; instanceId: string }
      if (method === 'miniapps.openView') {
        const { instanceId } = there.open(p, 'ui://board/main')
        await beforeOpened()
        return opened(instanceId)
      }
      if (method === 'miniapps.recoverView') return opened(there.list()[0]!.id)
      if (method === 'miniapps.closeView') {
        there.close(p.instanceId)
        return { ok: true }
      }
      return []
    },
    { port: remotePort },
  )
  remotePort = await remote.listen()
}

async function hub() {
  let port = 0
  const { host, links, server } = linkedHost(store, folder(), new FakeAdapter(), { token: TOKEN, listening: () => port })
  port = await server.listen()
  links.start()
  const connected = () => eventually(() => links.get('m1')?.reachable, 15_000)
  await connected()
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await links.stop()
    await host.apps.views.dispose()
    await server.close()
  }
  cleanups.push(stop)
  const { views } = host.apps
  return {
    stop,
    window: () => ui(port),
    windows: () => server.clientCount,
    held: () => (views as unknown as { linked: Map<string, { lease: { holder: number | null } }> }).linked,
    graceOver: () => views.sweepUnclaimed(Date.now() + LEASE_GRACE_MS),
    linkLost: async () => {
      await remote.close()
      await eventually(() => !links.get('m1')?.reachable)
    },
    disconnected: async () => {
      await links.disconnect('m1')
      await remote.close()
    },
    linkBack: async () => {
      await remoteUp()
      links.reconnect('m1')
      await connected()
    },
  }
}

type Hub = Awaited<ReturnType<typeof hub>>
const unclaimed = (h: Hub, id: string) => eventually(() => h.held().get(id)?.lease.holder === null)

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(SshTunnel.prototype, 'open').mockImplementation(async () => {
    const line = lineFor(remotePort, { version: APP_VERSION })
    return { url: `ws://127.0.0.1:${remotePort}`, auth: authTo(remotePort), line, localPort: remotePort }
  })
  store = withMachine(new Store())
  there = new ViewHost({ allowedOrigins: [], source: null, ports: null as never, hostPort: () => null, log: () => {} })
  beforeOpened = async () => {}
  remotePort = 0
  await remoteUp()
  cleanups.push(() => remote.close())
})
afterEach(async () => {
  await runCleanups()
  vi.restoreAllMocks()
})

describe("a linked computer's mini app view, once its window here is gone (#3212)", () => {
  it('is closed there after the grace, and one a window still holds stays', async () => {
    const h = await hub()
    const [leaves, stays] = [await h.window(), await h.window()]
    const a = (await leaves.call('miniapps.openView', BOARD)).instanceId as string
    const b = (await stays.call('miniapps.openView', BOARD)).instanceId as string
    leaves.close()
    await unclaimed(h, a)
    h.graceOver()
    await eventually(() => !openThere().includes(a))
    expect(openThere()).toEqual([b])
    expect(await stays.call('miniapps.holdViews', { instanceIds: [a, b] })).toEqual({ missing: [a] })
  })

  it.each(['linkLost', 'disconnected'] as const)('is closed there once the link is back, when the grace ended without it; %s alone closes nothing', async (away) => {
    const h = await hub()
    const [leaves, stays] = [await h.window(), await h.window()]
    const a = (await leaves.call('miniapps.openView', BOARD)).instanceId as string
    const b = (await stays.call('miniapps.openView', BOARD)).instanceId as string
    await h[away]()
    leaves.close()
    await unclaimed(h, a)
    h.graceOver()
    if (away === 'disconnected') await eventually(() => h.held().has(a))
    expect(openThere()).toEqual([a, b])
    await h.linkBack()
    await eventually(() => !openThere().includes(a))
    expect(openThere()).toEqual([b])
  })

  it('is closed there by the next start of the host, unless a window claims it first', async () => {
    const before = await hub()
    const w = await before.window()
    const a = (await w.call('miniapps.openView', BOARD)).instanceId as string
    const b = (await w.call('miniapps.openView', BOARD)).instanceId as string
    await before.stop()
    const h = await hub()
    const back = await h.window()
    expect(await back.call('miniapps.holdViews', { instanceIds: [b] })).toEqual({ missing: [] })
    h.graceOver()
    await eventually(() => !openThere().includes(a))
    expect(openThere()).toEqual([b])
  })

  it('stays in the stored list while its close is under way, whatever else is written meanwhile', () => {
    let stored = ['m1.a']
    const views = new ViewHost({ allowedOrigins: [], source: null, ports: null as never, hostPort: () => null, linked: { read: () => stored, write: (ids) => (stored = [...ids]), close: () => new Promise(() => {}) } })
    views.sweepUnclaimed(Date.now() + LEASE_GRACE_MS)
    views.openLinked('m2.b', 1)
    expect(stored.sort()).toEqual(['m1.a', 'm2.b'])
  })

  it('is closed there when the window left while it was opening', async () => {
    const h = await hub()
    const w = await h.window()
    let answer = () => {}
    const answered = new Promise<void>((r) => (answer = r))
    beforeOpened = () => answered
    void w.call('miniapps.openView', BOARD)
    await eventually(() => openThere().length === 1)
    w.close()
    await eventually(() => h.windows() === 0)
    answer()
    await eventually(() => h.held().size === 1)
    h.graceOver()
    await eventually(() => openThere().length === 0)
  })

  it('stays when another window took it over before the first one was answered', async () => {
    const h = await hub()
    const [leaves, takes] = [await h.window(), await h.window()]
    const answers = vi.spyOn(ViewHost.prototype, 'openLinked')
    let answer = () => {}
    const answered = new Promise<void>((r) => (answer = r))
    beforeOpened = () => answered
    const asked = { ...BOARD, openKey: 'k'.repeat(32) }
    void leaves.call('miniapps.openView', asked)
    await eventually(() => openThere().length === 1)
    leaves.close()
    await eventually(() => h.windows() === 1)
    const a = (await takes.call('miniapps.recoverView', asked)).instanceId as string
    answer()
    await eventually(() => answers.mock.calls.length === 2)
    h.graceOver()
    expect(h.held().has(a)).toBe(true)
    expect(openThere()).toEqual([a])
  })

  it('without a lease here is not closed later because one close did not get through', async () => {
    const h = await hub()
    const w = await h.window()
    const inline = there.open({ appId: 'board', projectId: 'p1' }, 'ui://board/main').instanceId
    const leased = (await w.call('miniapps.openView', BOARD)).instanceId as string
    await h.linkLost()
    for (const instanceId of [`m1.${inline}`, leased]) await expect(w.call('miniapps.closeView', { instanceId })).rejects.toThrow()
    await h.linkBack()
    await eventually(() => !openThere().includes(leased))
    await eventually(() => store.settings.appSetting('views.linked') === '[]')
    expect(openThere()).toEqual([`m1.${inline}`])
  })

  it('that the person closed while the link was away is closed there when it is back', async () => {
    const h = await hub()
    const w = await h.window()
    const a = (await w.call('miniapps.openView', BOARD)).instanceId as string
    await h.linkLost()
    await expect(w.call('miniapps.closeView', { instanceId: a })).rejects.toThrow()
    expect(openThere()).toEqual([a])
    await h.linkBack()
    await eventually(() => openThere().length === 0)
    await eventually(() => store.settings.appSetting('views.linked') === '[]')
  })
})
