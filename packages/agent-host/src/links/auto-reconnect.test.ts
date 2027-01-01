import { afterEach, describe, expect, it, vi } from 'vitest'
import { wireHostMail } from '../sessions/host-mail.test-helpers.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APP_VERSION, MachineInfo, PROTOCOL_VERSION, type NormalizedEvent } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { linkedReader } from '../sessions/remote/linked-reader.test-helpers.js'
import type { RoutedMachine } from './router.js'
import { Qualifier } from './qualifier.js'
import type { ConnectionLine, Endpoint, Tunnel } from './tunnel.js'
import { hubSelfId } from './self-id.js'
import { storeRegistry } from './stored.js'
import { hubSide, machineServer, remoteHost as pairRemoteHost, withMachine } from './linked-pair.test-helpers.js'
import { cleanups, directTunnel, folder, lineFor, runCleanups, seedSession } from './links-world.test-helpers.js'
import { eventually, quietFor, SLOW } from '../../../../tooling/test-timing.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'

afterEach(runCleanups)

const remoteHost = (store = new Store()) => pairRemoteHost(0, store, { version: APP_VERSION })

async function bounce(remote: Awaited<ReturnType<typeof remoteHost>>) {
  await remote.server.close()
  const server = machineServer(remote.onRpc, { port: remote.port })
  await server.listen()
  cleanups.push(() => server.close())
}

class ControlledTunnel implements Tunnel {
  opens = 0
  closes = 0
  unreachable = false
  failure: string | null = null
  openMs = 0
  private downListener: ((reason: string) => void) | undefined
  constructor(private readonly line: () => ConnectionLine) {}
  async open(): Promise<Endpoint> {
    this.opens++
    if (this.openMs) await new Promise((r) => setTimeout(r, this.openMs))
    if (this.unreachable) throw new Error(this.failure ?? 'ssh could not reach laptop: ssh: connect to host laptop port 22: Operation timed out')
    return directTunnel(this.line).open()
  }
  onDown(listener: (reason: string) => void): void {
    this.downListener = listener
  }
  drop(): void {
    this.downListener?.('ssh exited')
  }
  async close(): Promise<void> {
    this.closes++
  }
}

type HubOptions = { autoReconnect?: boolean; store?: Store; tunnel?: (line: () => ConnectionLine) => Tunnel; deps?: Partial<MachineDeps> }

async function hubHost(line: () => ConnectionLine, o: HubOptions = {}) {
  const store = o.store ?? new Store()
  if (!storeRegistry(store).list().length) {
    withMachine(store, { name: 'Laptop', sshTarget: 'laptop' })
    if (o.autoReconnect === false) storeRegistry(store).setAutoReconnect('m1', false)
  }
  const { mgr, link } = hubSide(store)
  const tunnels: Tunnel[] = []
  const events: NormalizedEvent[] = []
  const tunnelFor = () => {
    const t = o.tunnel ? o.tunnel(line) : new ControlledTunnel(line)
    tunnels.push(t)
    return t
  }
  const { links, router } = await link({ tunnelFor, ...o.deps }, { heard: (e) => void events.push(e) })
  links.start()
  const call = (method: string, params: unknown = {}) => router.handle(method, params) as Promise<any>
  const row = () => links.list()[0]!
  return { links, store, mgr, call, router, row, events, tunnel: () => tunnels[0] as ControlledTunnel }
}

const WINDOW_MS = 400 * SLOW

function checkout(url: string): string {
  const dir = folder()
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first')
  git('remote', 'add', 'origin', url)
  return dir
}

describe('a data folder kept with the machine that this build does not take (#1903)', () => {
  it('is said once on the row, with no ssh and no retry', async () => {
    const store = new Store()
    storeRegistry(store).add({ id: 'm1', name: 'Laptop', sshTarget: 'laptop', remote: { shell: 'posix', dataDir: '/tmp/cc\\' }, addedAt: 1 })
    const hub = await hubHost(() => lineFor(1), { store })
    await eventually(() => hub.row().status === 'unreachable')
    expect(hub.row().error).toMatch(/^Not a data folder Centralu can name there: \/tmp\/cc\\ .*; remove Laptop and add it again with another$/)
    await new Promise((r) => setTimeout(r, 600))
    expect(hub.events.filter((e) => e.type === 'machine_status' && e.machine.status === 'connecting')).toEqual([])
    expect(hub.tunnel().opens).toBe(0)
  })
})

describe('the switch is kept with the machine (#1341)', () => {
  it('is on by default; a restarted hub reads the person’s choice, and the row says it', async () => {
    const remote = await remoteHost()
    const store = new Store()
    const first = await hubHost(() => lineFor(remote.port), { store })
    expect(first.row()).toMatchObject({ autoReconnect: true })
    expect(await first.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })).toMatchObject({ autoReconnect: false })
    await first.links.stop()

    expect(storeRegistry(store).list()).toEqual([expect.objectContaining({ id: 'm1', autoReconnect: false })])
    const second = await hubHost(() => lineFor(remote.port), { store })
    expect(second.row()).toMatchObject({ autoReconnect: false })
  })
})

describe('a machine with Auto reconnect off (#1341)', () => {
  it('tries once when the hub starts, and connects when it can', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.tunnel().opens).toBe(1)
  })

  it('does not try again after a drop within the backoff window; Connect connects', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    hub.tunnel().drop()
    expect(hub.row().status).toBe('unreachable')
    expect(hub.row().error).toMatch(/ended \(ssh exited\); press Reconnect to try again$/)

    await quietFor(WINDOW_MS)
    expect(hub.tunnel().opens).toBe(1)
    expect(hub.row().status).toBe('unreachable')

    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.tunnel().opens).toBe(2)
  })

  it('does not try again after a failed attempt; Connect tries, and keeps trying only as one attempt does', async () => {
    const remote = await remoteHost()
    let tunnel: ControlledTunnel | undefined
    const hub = await hubHost(() => lineFor(remote.port), {
      autoReconnect: false,
      tunnel: (line) => {
        tunnel = new ControlledTunnel(line)
        tunnel.unreachable = true
        return tunnel
      },
    })
    await eventually(() => hub.row().status === 'away')
    await quietFor(WINDOW_MS)
    expect(tunnel!.opens).toBe(1)

    tunnel!.unreachable = false
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
    expect(tunnel!.opens).toBe(2)
  })

  it('dials a short drop again at once, over the same forward: a host that is back within the redials reconnects with no new ssh', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    const resyncs = () => hub.events.filter((e: any) => e.type === 'machine_resync').length
    const before = resyncs()
    await bounce(remote)
    await eventually(() => resyncs() > before && hub.row().status === 'connected')
    expect(hub.tunnel().opens).toBe(1)
    expect(hub.tunnel().closes).toBe(0)
  })

  it('is not said to wait for the person while it redials after a drop', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    await remote.server.close()
    await eventually(() => hub.row().status === 'unreachable')
    expect(hub.row().error).toMatch(/; reconnecting$/)
    expect(hub.links.get('m1')!.down.waitsForPerson).toBeUndefined()
    await eventually(() => hub.links.get('m1')!.down.waitsForPerson === true)
  })

  it('stays down after the redials fail: the link says so, closes the forward and waits for Connect', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    await remote.server.close()
    await eventually(() => hub.row().status === 'unreachable' && /press Reconnect to try again$/.test(hub.row().error ?? ''))
    await quietFor(WINDOW_MS)
    expect(hub.tunnel().opens).toBe(1)
    expect(hub.row().status).toBe('unreachable')
  })

  it('is not said to wait for the person while its attempt at the start is under way', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), {
      autoReconnect: false,
      tunnel: (line) => {
        const t = new ControlledTunnel(line)
        t.openMs = 400 * SLOW
        return t
      },
    })
    const machine = hub.links.get('m1')!
    expect(hub.row().status).toBe('connecting')
    expect(machine.down.waitsForPerson).toBeUndefined()
    await eventually(() => hub.row().status === 'connected')
    expect(machine.down.waitsForPerson).toBeUndefined()
    hub.tunnel().drop()
    expect(machine.down.waitsForPerson).toBe(true)
  })

  it('turned off while connected, it stays connected, and a later drop is not retried', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => hub.row().status === 'connected')
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
    await quietFor(150)
    expect(hub.row().status).toBe('connected')
    hub.tunnel().drop()
    await quietFor(WINDOW_MS)
    expect(hub.row().status).toBe('unreachable')
    expect(hub.tunnel().opens).toBe(1)
  })

  it('closes the ssh forward once its client gave up redialling, since nothing uses it before Connect', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.tunnel().closes).toBe(0)
    await remote.server.close()
    await eventually(() => hub.tunnel().closes >= 1)
    expect(hub.row().status).toBe('unreachable')
  })

  it('turning it off does not cancel the retries of an install or update that is running; the switch takes effect after', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => hub.row().status === 'connected')
    ;(hub.links.get('m1') as unknown as { busy: string }).busy = 'update'
    hub.tunnel().unreachable = true
    hub.tunnel().drop()
    await eventually(() => hub.tunnel().opens >= 3)
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
    const opens = hub.tunnel().opens
    hub.tunnel().unreachable = false
    await eventually(() => hub.tunnel().opens > opens && hub.row().status === 'connected')
  })

  it('turned off while a retry waits, the retry is cancelled and the row says it waits for Connect', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { deps: { retryMs: [200 * SLOW, 400 * SLOW] } })
    await eventually(() => hub.row().status === 'connected')
    hub.tunnel().unreachable = true
    hub.tunnel().drop()
    expect(hub.row().error).toMatch(/; reconnecting$/)
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
    expect(hub.row().error).toMatch(/; press Reconnect to try again$/)
    await quietFor(600 * SLOW)
    expect(hub.tunnel().opens).toBe(1)
  })

  it('turned on while it is away, it tries again at once', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    hub.tunnel().drop()
    await quietFor(150)
    expect(hub.tunnel().opens).toBe(1)
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: true })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.tunnel().opens).toBe(2)
    hub.tunnel().drop()
    await eventually(() => hub.tunnel().opens === 3 && hub.row().status === 'connected')
  })

  it('still looks again at the versions that held it, and connects nothing', async () => {
    const remote = await remoteHost()
    let line = lineFor(remote.port, { protocolVersion: PROTOCOL_VERSION + 1 })
    const hub = await hubHost(() => line, { autoReconnect: false, deps: { versionsRetryMs: 100 } })
    await eventually(() => hub.row().status === 'versions_differ')
    line = lineFor(remote.port)
    await eventually(() => hub.row().status === 'unreachable')
    expect(hub.row().error).toContain('Auto reconnect is off')
    expect(hub.row().versions).toMatchObject({ compatible: true })
    const opens = hub.tunnel().opens
    await quietFor(300)
    expect(hub.tunnel().opens).toBe(opens)
    expect(hub.row().status).toBe('unreachable')
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
  })
})

describe('a call that needs a machine that is connecting (#1341)', () => {
  async function connecting(deps: Partial<MachineDeps> = {}) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-app', path: checkout('git@github.com:me/app.git'), name: 'app-checkout' })
    seedSession(remoteStore, 'p-app', 'w1', 'worker', 'ext-w1')
    const remote = await remoteHost(remoteStore)
    let tunnel: ControlledTunnel | undefined
    const hub = await hubHost(() => lineFor(remote.port), {
      autoReconnect: false,
      deps,
      tunnel: (line) => {
        tunnel = new ControlledTunnel(line)
        tunnel.openMs = 500 * SLOW
        return tunnel
      },
    })
    const reader = linkedReader(() => hub.links.all(), (method, params) => hub.call(method, params))
    return { hub, reader, tunnel: () => tunnel! }
  }

  it('waits for the attempt and then goes through', async () => {
    const { hub, reader } = await connecting()
    expect(hub.row().status).toBe('connecting')
    expect(await reader.read('m1.w1', 1)).toMatchObject({ ok: true })
    expect(hub.row().status).toBe('connected')
  })

  it('waits only so long, then says it is not reachable right now; it does not say the person must connect it', async () => {
    const { hub, reader } = await connecting({ attemptWaitMs: 50 })
    const r = await reader.read('m1.w1', 1)
    expect(r).toMatchObject({ ok: false, said: { fact: 'away', computer: expect.any(String) } })
    expect(r).not.toMatchObject({ said: { waitsForPerson: true } })
    await eventually(() => hub.row().status === 'connected')
  })

  it('answers at once when nothing is trying', async () => {
    const { hub, reader, tunnel } = await connecting()
    await eventually(() => hub.row().status === 'connected')
    tunnel().drop()
    const at = Date.now()
    expect(await reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', waitsForPerson: true } })
    expect(Date.now() - at).toBeLessThan(200 * SLOW)
  })
})

describe('a machine that does not answer (#1398)', () => {
  const NO_ANSWER = 'ssh could not reach laptop: ssh: connect to host laptop port 22: Operation timed out'
  const REAL_FAILURE = 'ssh could not reach laptop: me@laptop: Permission denied (publickey).'

  async function down(failure: string, deps: Partial<MachineDeps> = {}, autoReconnect = true, port?: number) {
    let tunnel: ControlledTunnel | undefined
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(port ?? remote.port), {
      autoReconnect,
      deps,
      tunnel: (line) => {
        tunnel = new ControlledTunnel(line)
        tunnel.unreachable = true
        tunnel.failure = failure
        return tunnel
      },
    })
    const statuses = () => hub.events.flatMap((e: any) => (e.type === 'machine_status' ? [e.machine.status as string] : []))
    return { hub, tunnel: () => tunnel as ControlledTunnel, statuses, remote }
  }

  it("shows a machine that gave no answer as away, with ssh's line kept as the details", async () => {
    const { hub } = await down(NO_ANSWER)
    await eventually(() => hub.row().status === 'away')
    expect(hub.row().error).toBe(NO_ANSWER)
  })

  it('keeps a real failure an error, with its reason', async () => {
    const { hub } = await down(REAL_FAILURE)
    await eventually(() => hub.row().status === 'unreachable')
    expect(hub.row().error).toBe(REAL_FAILURE)
  })

  it('says when it was last connected: a machine that was up and went to sleep', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => hub.row().status === 'connected')
    const connectedAt = hub.row().lastConnectedAt
    expect(connectedAt).toEqual(expect.any(Number))
    hub.tunnel().unreachable = true
    hub.tunnel().drop()
    expect(hub.row().status).toBe('unreachable')
    await eventually(() => hub.row().status === 'away')
    expect(hub.row().lastConnectedAt as number).toBeGreaterThanOrEqual(connectedAt as number)
    expect(hub.row().lastConnectedAt as number).toBeLessThanOrEqual(Date.now())
  })

  it('still says when it was last connected after this host restarted while the machine slept', async () => {
    const remote = await remoteHost()
    const store = new Store()
    const first = await hubHost(() => lineFor(remote.port), { store })
    await eventually(() => first.row().status === 'connected')
    first.tunnel().unreachable = true
    first.tunnel().drop()
    await eventually(() => first.row().status === 'away')
    const seen = first.row().lastConnectedAt
    expect(seen).toEqual(expect.any(Number))
    await first.links.stop()

    const second = await hubHost(() => lineFor(remote.port), {
      store,
      tunnel: (line) => {
        const t = new ControlledTunnel(line)
        t.unreachable = true
        return t
      },
    })
    await eventually(() => second.row().status === 'away')
    expect(second.row().lastConnectedAt).toBe(seen)
  })

  it('says a machine that was never connected was never connected', async () => {
    const { hub } = await down(NO_ANSWER)
    await eventually(() => hub.row().status === 'away')
    expect(hub.row().lastConnectedAt).toBeNull()
  })

  it('shows a Connect pressed during an attempt as connecting when it joins an attempt that is under way, not as nothing', async () => {
    const { hub, tunnel, statuses } = await down(NO_ANSWER, { retryMs: [20 * SLOW, 20 * SLOW] })
    await eventually(() => hub.row().status === 'away')
    tunnel().openMs = 600 * SLOW
    const opens = tunnel().opens
    await eventually(() => tunnel().opens > opens)
    expect(hub.row().status).toBe('away')
    const before = statuses().length
    await hub.call('machines.reconnect', { machineId: 'm1' })
    expect(statuses().slice(before)).toContain('connecting')
  })

  it('tries at once when Auto reconnect is turned on while it is away', async () => {
    const { hub, tunnel } = await down(NO_ANSWER, {}, false)
    await eventually(() => hub.row().status === 'away')
    const opens = tunnel().opens
    tunnel().unreachable = false
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: true })
    await eventually(() => hub.row().status === 'connected')
    expect(tunnel().opens).toBeGreaterThan(opens)
  })

  it('does not keep the time of an attempt it will not make: Disconnect, then Connect', async () => {
    const { hub, tunnel } = await down(NO_ANSWER, { retryMs: [60_000, 60_000] })
    await eventually(() => hub.row().status === 'away' && hub.row().nextAttemptAt !== null)
    await quietFor(1_500)
    await hub.call('machines.disconnect', { machineId: 'm1' })
    tunnel().unreachable = true
    const from = hub.events.length
    const pressed = Date.now()
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'away')
    const told = hub.events.slice(from).flatMap((e: any) => (e.type === 'machine_status' && e.machine.status === 'away' ? [e.machine.nextAttemptAt as number | null] : []))
    expect(told.length).toBeGreaterThan(0)
    for (const at of told) expect(at === null || at > pressed + 59_000).toBe(true)
  })
  it('stays away between attempts that fail alike, without flipping to connecting', async () => {
    const { hub, tunnel, statuses } = await down(NO_ANSWER)
    await eventually(() => tunnel().opens >= 5)
    const seen = statuses()
    expect(seen).toContain('away')
    expect(seen.slice(seen.indexOf('away'))).not.toContain('connecting')
    expect(hub.row().status).toBe('away')
  })

  it('says when the next attempt is due, and tells the windows again at each attempt, though the status does not change', async () => {
    const { hub, tunnel } = await down(NO_ANSWER, { retryMs: [150 * SLOW, 150 * SLOW] })
    await eventually(() => hub.row().status === 'away' && hub.row().nextAttemptAt !== null)
    expect(hub.row().nextAttemptAt as number).toBeGreaterThan(Date.now() - 50)
    await eventually(() => tunnel().opens >= 4)
    const told = hub.events.flatMap((e: any) => (e.type === 'machine_status' && e.machine.status === 'away' && e.machine.nextAttemptAt ? [e.machine.nextAttemptAt as number] : []))
    expect(new Set(told).size).toBeGreaterThanOrEqual(3)
    expect([...told]).toEqual([...told].sort((a, b) => a - b))
  })

  it('says no attempt is due when Auto reconnect is off, and tries none', async () => {
    const { hub, tunnel } = await down(NO_ANSWER, {}, false)
    await eventually(() => hub.row().status === 'away')
    expect(hub.row().nextAttemptAt).toBeNull()
    const opens = tunnel().opens
    await quietFor(WINDOW_MS)
    expect(tunnel().opens).toBe(opens)
  })

  it('is connecting while the person\'s Connect tries, and connected at once when the machine answers', async () => {
    const { hub, tunnel, statuses } = await down(NO_ANSWER, { retryMs: [60_000, 60_000] })
    await eventually(() => hub.row().status === 'away')
    const before = statuses().length
    tunnel().unreachable = false
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
    expect(statuses().slice(before)).toContain('connecting')
    expect(hub.row().nextAttemptAt).toBeNull()
  })

  it('is not away once ssh answers, whatever comes of the rest of the attempt', async () => {
    const { hub, tunnel, statuses } = await down(NO_ANSWER, { retryMs: [200 * SLOW, 200 * SLOW] }, true, 1)
    await eventually(() => hub.row().status === 'away')
    const away = statuses().length
    tunnel().unreachable = false
    tunnel().failure = null
    await eventually(() => statuses().length > away)
    expect(statuses()[away]).toBe('connecting')
  })
})

describe('a machine with Auto reconnect on (#1341)', () => {
  it('tries again after a failed attempt, and after a drop, on the backoff as before', async () => {
    const remote = await remoteHost()
    let tunnel: ControlledTunnel | undefined
    const hub = await hubHost(() => lineFor(remote.port), {
      tunnel: (line) => {
        tunnel = new ControlledTunnel(line)
        tunnel.unreachable = true
        return tunnel
      },
    })
    await eventually(() => tunnel!.opens >= 3)
    expect(hub.row().status).toBe('away')
    tunnel!.unreachable = false
    await eventually(() => hub.row().status === 'connected')

    const opens = tunnel!.opens
    tunnel!.drop()
    expect(hub.row().error).toMatch(/; reconnecting$/)
    await eventually(() => tunnel!.opens > opens && hub.row().status === 'connected')
  })
})

describe('the person’s Disconnect and Connect (#1134)', () => {
  it('disconnects it without unlinking it and connects it again, whatever the switch says', async () => {
    for (const autoReconnect of [true, false]) {
      const remote = await remoteHost()
      const p = await remote.mgr.projects.creation.addProject(folder())
      const hub = await hubHost(() => lineFor(remote.port), { autoReconnect })
      await eventually(() => hub.row().status === 'connected')

      expect(await hub.call('machines.disconnect', { machineId: 'm1' })).toMatchObject({ status: 'disconnected', error: null })
      expect(hub.links.list().map((m) => m.id)).toEqual(['m1'])
      expect(await hub.call('projects.list')).toEqual([expect.objectContaining({ id: `m1.${p.id}`, unreachable: true })])
      const opens = hub.tunnel().opens
      await quietFor(300)
      expect(hub.tunnel().opens).toBe(opens)
      expect(hub.row().status).toBe('disconnected')

      await hub.call('machines.reconnect', { machineId: 'm1' })
      await eventually(() => hub.row().status === 'connected')
    }
  })

  it('its sessions keep running there while it is not connected, and what they said is read once it is back', async () => {
    const remote = await remoteHost()
    const p = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    const s = await hub.call('agents.createSession', { projectId: `m1.${p.id}`, cwd: p.path, tool: 'claude' })
    await hub.call('machines.disconnect', { machineId: 'm1' })

    const there = s.id.slice('m1.'.length)
    await remote.mgr.inputs.send(there, 'while you were away')
    await eventually(async () => (await remote.mgr.record.loadMessages(there, 200)).some((m: any) => m.payload?.text === 'echo: while you were away'))
    await eventually(() => remote.mgr.table.listSessions().find((x) => x.id === there)?.state === 'waiting_input')
    await expect(hub.call('messages.load', { sessionId: s.id })).rejects.toMatchObject({ data: { reason: 'unreachable' } })

    const resyncs = hub.events.filter((e: any) => e.type === 'machine_resync').length
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.events.filter((e: any) => e.type === 'machine_resync').length).toBeGreaterThan(resyncs)
    const history = await hub.call('messages.load', { sessionId: s.id })
    expect(history.some((m: any) => m.payload?.text === 'echo: while you were away')).toBe(true)
  })

  it('an operation the person asks of a disconnected machine connects it first, and it stays up', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: false })
    await eventually(() => hub.row().status === 'connected')
    await hub.call('machines.disconnect', { machineId: 'm1' })
    await expect(hub.call('machines.autostart', { machineId: 'm1' })).rejects.toThrow(/no shell/)
    await eventually(() => hub.row().status === 'connected')
    await quietFor(300)
    expect(hub.row().status).toBe('connected')
  })
})

describe('the backoff after a good connection (#1134)', () => {
  it('starts again from its first step once a connection stayed up a while', async () => {
    const remote = await remoteHost()
    let tunnel: ControlledTunnel | undefined
    const hub = await hubHost(() => lineFor(remote.port), {
      tunnel: (line) => {
        tunnel = new ControlledTunnel(line)
        tunnel.unreachable = true
        return tunnel
      },
      deps: { retryMs: [10, 60_000], stableMs: 20 },
    })
    await eventually(() => tunnel!.opens >= 3)
    tunnel!.unreachable = false
    await eventually(() => hub.row().status === 'connected')
    await eventually(() => (hub.links.get('m1') as unknown as { link: { attempt: number } }).link.attempt === 0)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    try {
      tunnel!.drop()
      const delays = timers.mock.calls.map((c) => c[1])
      expect(delays.at(-1)).toBe(10)
    } finally {
      timers.mockRestore()
    }
    await eventually(() => hub.row().status === 'connected')
  })
})

describe('the setting across builds (#1341)', () => {
  const row = {
    id: 'm1', name: 'Laptop', sshTarget: 'laptop', shell: 'posix', wslDistro: null, command: null, status: 'connected', error: null, versions: null,
    lastConnectedAt: null, localPort: null, sameLocalPort: false, hostStarted: null, install: null, operation: null, autostart: null, elevated: null,
  }

  it('reads a row from an older hub, which sends none, as on; and a value it does not know the same', () => {
    expect(MachineInfo.parse(row).autoReconnect).toBe(true)
    expect(MachineInfo.parse({ ...row, autoReconnect: 'on_tuesdays' }).autoReconnect).toBe(true)
    expect(MachineInfo.parse({ ...row, autoReconnect: false }).autoReconnect).toBe(false)
  })

  it('reads a status a newer hub may send and this window does not know as unreachable', () => {
    expect(MachineInfo.parse({ ...row, status: 'asleep' }).status).toBe('unreachable')
  })

  it('reads a machine an older host stored as connecting when needed with the switch off, and one with no value as on', () => {
    const store = new Store()
    store.machines.addLinkedMachine({ id: 'm1', name: 'Laptop', sshTarget: 'laptop', remote: { shell: 'posix' }, addedAt: 1 })
    expect(store.machines.listLinkedMachines()[0]!.autoReconnect).toBe(true)
    store.machines.addLinkedMachine({ id: 'm2', name: 'Server', sshTarget: 'server', remote: { shell: 'posix' }, addedAt: 2 })
    ;(store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db
      .prepare(`UPDATE linked_machines SET connect = 'when_needed' WHERE id = 'm2'`)
      .run()
    expect(store.machines.listLinkedMachines().map((m) => [m.id, m.autoReconnect])).toEqual([['m1', true], ['m2', false]])
    store.machines.setLinkedMachineAutoReconnect('m1', false)
    expect(store.machines.listLinkedMachines()[0]!.autoReconnect).toBe(false)
    store.machines.setLinkedMachineAutoReconnect('m1', true)
    expect(store.machines.listLinkedMachines()[0]!.autoReconnect).toBe(true)
    store.close()
  })
})

describe("an agent's call on a machine nothing here will connect is answered at once (#1341)", () => {
  async function rig(o: { off?: boolean; deps?: Partial<MachineDeps> } = {}) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-app', path: checkout('git@github.com:me/app.git'), name: 'app-checkout' })
    seedSession(remoteStore, 'p-app', 'w1', 'worker', 'ext-w1')
    const remote = await remoteHost(remoteStore)
    const hubStore = new Store()
    hubStore.projects.addProject({ id: 'p-hub', path: checkout('https://github.com/me/app'), name: 'app' })
    seedSession(hubStore, 'p-hub', 'h1', 'worker', 'ext-h1')
    const hub = await hubHost(() => lineFor(remote.port), { store: hubStore, ...(o.deps ? { deps: o.deps } : {}) })
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    wireHostMail(hub.mgr, hubStore)
    await eventually(() => hub.row().status === 'connected')
    if (o.off !== false) {
      await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
      hub.tunnel().drop()
      await eventually(() => hub.row().status === 'unreachable')
    }
    const opens = hub.tunnel().opens
    const name = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === 'p-app')!.name
    const reader = linkedReader(() => hub.links.all(), (method, params) => hub.call(method, params))
    return { remote, hub, opens, name, reader }
  }
  const askThePerson = expect.stringContaining('ask the person to connect it')

  it('start_agent with the machine says it is not connected and who can connect it, and connects nothing', async () => {
    const { hub, opens } = await rig()
    const at = Date.now()
    const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Laptop' })
    expect(r).toMatchObject({ state: 'refused', text: askThePerson })
    expect(Date.now() - at).toBeLessThan(5_000 * SLOW)
    await quietFor(WINDOW_MS)
    expect(hub.tunnel().opens).toBe(opens)
    expect(hub.row().status).toBe('unreachable')
  })

  it('does the same for a machine the person disconnected, whatever the switch says', async () => {
    const { hub, opens } = await rig({ off: false })
    await hub.call('machines.disconnect', { machineId: 'm1' })
    expect(await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Laptop' })).toMatchObject({ state: 'refused', text: askThePerson })
    expect(hub.tunnel().opens).toBe(opens)
  })

  it('reading a session there says so too', async () => {
    const { hub, opens, reader } = await rig()
    expect(await reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', waitsForPerson: true } })
    expect(hub.tunnel().opens).toBe(opens)
  })

  it('a machine with the switch on that is away is still said to be away for now, as before', async () => {
    const { hub } = await rig({ off: false, deps: { retryMs: [30_000, 30_000] } })
    hub.tunnel().unreachable = true
    hub.tunnel().drop()
    expect(hub.row().status).toBe('unreachable')
    const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Laptop' })
    expect(r).toMatchObject({ state: 'refused', text: expect.stringContaining('Laptop is not reachable right now; the attempt to connect it just now failed') })
    expect((r as { text: string }).text).not.toContain('ask the person')
  })

  it('once the person connects it, the same call goes through', async () => {
    const { hub } = await rig()
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
    expect(await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Laptop' })).toEqual({
      state: 'refused',
      text: 'Laptop could not do it: Only a linked computer starts a session here, once it has offered itself on this connection.',
    })
  })
})

describe("an agent's call that needs a machine whose link is down makes it connect now (#1532)", () => {
  async function rig(o: { autoReconnect?: boolean; deps?: Partial<MachineDeps> } = {}) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-app', path: checkout('git@github.com:me/app.git'), name: 'app-checkout' })
    seedSession(remoteStore, 'p-app', 'w1', 'worker', 'ext-w1')
    const remote = await remoteHost(remoteStore)
    const hub = await hubHost(() => lineFor(remote.port), {
      ...(o.autoReconnect === false ? { autoReconnect: false } : {}),
      deps: { retryMs: [60_000, 300_000], ...o.deps },
    })
    await eventually(() => hub.row().status === 'connected')
    const reader = linkedReader(() => hub.links.all(), (method, params) => hub.call(method, params))
    return { hub, reader, tunnel: hub.tunnel(), remote }
  }
  type Rig = Awaited<ReturnType<typeof rig>>
  async function drop(r: Rig, { sshAnswers }: { sshAnswers: boolean }): Promise<void> {
    r.tunnel.unreachable = !sshAnswers
    r.tunnel.drop()
    await eventually(() => r.hub.row().status === 'unreachable')
  }

  it('starts one attempt at once, skipping the backoff, and goes through when it connects', async () => {
    const r = await rig()
    await drop(r, { sshAnswers: true })
    const opens = r.tunnel.opens
    const at = Date.now()
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 1)
    expect(r.hub.row().status).toBe('connected')
    expect(Date.now() - at).toBeLessThan(10_000 * SLOW)
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 1)
  })

  it('also covers the lookup of a project a start_agent needs, and a read of a session there', async () => {
    const r = await rig({ deps: { callWindowMs: 50 } })
    await drop(r, { sshAnswers: true })
    const opens = r.tunnel.opens
    expect((await r.reader.projects({ machineId: 'm1' })).away).toEqual([])
    expect(r.hub.row().status).toBe('connected')
    expect(r.tunnel.opens).toBe(opens + 1)
    await drop(r, { sshAnswers: true })
    await quietFor(80)
    const read = await r.reader.read('m1.w1', 1)
    expect(JSON.stringify(read)).not.toContain('not reachable')
    expect(r.hub.row().status).toBe('connected')
    expect(r.tunnel.opens).toBe(opens + 2)
  })

  it('makes one attempt for ten calls at once', async () => {
    const r = await rig()
    await drop(r, { sshAnswers: true })
    r.tunnel.openMs = 150 * SLOW
    const opens = r.tunnel.opens
    const answers = await Promise.all(Array.from({ length: 10 }, () => r.reader.read('m1.w1', 1)))
    expect(answers.every((a) => a.ok)).toBe(true)
    expect(r.tunnel.opens).toBe(opens + 1)
  })

  it("makes one attempt for the person's Connect and a call at the same moment, whichever comes first", async () => {
    const r = await rig()
    await drop(r, { sshAnswers: true })
    r.tunnel.openMs = 150 * SLOW
    let opens = r.tunnel.opens
    const [pressed, read] = await Promise.all([r.hub.call('machines.reconnect', { machineId: 'm1' }), r.reader.read('m1.w1', 1)])
    expect(pressed).toMatchObject({ id: 'm1' })
    expect(read).toMatchObject({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 1)

    await drop(r, { sshAnswers: true })
    opens = r.tunnel.opens
    const [read2] = await Promise.all([r.reader.read('m1.w1', 1), r.hub.call('machines.reconnect', { machineId: 'm1' })])
    expect(read2).toMatchObject({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 1)
  })

  it("lists every machine's projects without trying any of them: only an act that needs one does", async () => {
    const r = await rig()
    await drop(r, { sshAnswers: true })
    const opens = r.tunnel.opens
    expect((await r.reader.projects()).away).toEqual([expect.objectContaining({ machineId: 'm1' })])
    expect((await r.reader.projects({ ref: 'no-such-project' })).projects.filter((p) => p.name === 'no-such-project')).toEqual([])
    await quietFor(100)
    expect(r.tunnel.opens).toBe(opens)
    expect(r.hub.row().status).not.toBe('connected')
  })

  it('answers within the bound when the attempt fails, says why, and the backoff goes on from where it was', async () => {
    const r = await rig({ deps: { callWaitMs: 5_000 * SLOW } })
    await drop(r, { sshAnswers: false })
    const opens = r.tunnel.opens
    const at = Date.now()
    const answer = await r.reader.read('m1.w1', 1)
    expect(Date.now() - at).toBeLessThan(5_000 * SLOW)
    expect(answer).toMatchObject({ ok: false, said: { fact: 'away', attempt: expect.stringContaining('the attempt to connect it just now failed') } })
    expect(answer).toMatchObject({ said: { attempt: expect.stringContaining('Operation timed out') } })
    expect(r.tunnel.opens).toBe(opens + 1)
    await eventually(() => r.hub.row().status === 'away')
    expect(r.hub.row().nextAttemptAt! - Date.now()).toBeGreaterThan(90_000)
  })

  it('answers within the bound when the attempt is still under way, and the attempt goes on', async () => {
    const r = await rig({ deps: { callWaitMs: 100 * SLOW } })
    await drop(r, { sshAnswers: true })
    r.tunnel.openMs = 1_500 * SLOW
    const at = Date.now()
    const answer = await r.reader.read('m1.w1', 1)
    expect(Date.now() - at).toBeLessThan(1_000 * SLOW)
    expect(answer).toMatchObject({ ok: false, said: { fact: 'away', attempt: 'an attempt to connect it is still under way' } })
    await eventually(() => r.hub.row().status === 'connected')
  })

  it("waits no longer than its own bound for an attempt it did not start, the person's press for one", async () => {
    const r = await rig({ deps: { callWaitMs: 100 * SLOW } })
    await drop(r, { sshAnswers: true })
    r.tunnel.openMs = 1_500 * SLOW
    const opens = r.tunnel.opens
    const pressed = r.hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => r.tunnel.opens === opens + 1)
    const at = Date.now()
    const answer = await r.reader.read('m1.w1', 1)
    expect(Date.now() - at).toBeLessThan(1_000 * SLOW)
    expect(answer).toMatchObject({ ok: false, said: { fact: 'away', attempt: 'an attempt to connect it is still under way' } })
    await pressed
    expect(r.tunnel.opens).toBe(opens + 1)
  })

  it("waits no longer than its bound for an attempt another call started, once that call's bound has passed", async () => {
    const r = await rig({ deps: { callWaitMs: 400 * SLOW } })
    await drop(r, { sshAnswers: true })
    r.tunnel.openMs = 2_500 * SLOW
    const first = r.reader.read('m1.w1', 1)
    await first
    const at = Date.now()
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false })
    expect(Date.now() - at).toBeLessThan(1_000 * SLOW)
  })

  it('starts no other attempt within the window: a call after a failed one is answered at once', async () => {
    const r = await rig({ deps: { callWindowMs: 60_000 } })
    await drop(r, { sshAnswers: false })
    const opens = r.tunnel.opens
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false })
    expect(r.tunnel.opens).toBe(opens + 1)
    const at = Date.now()
    for (let i = 0; i < 5; i++) {
      expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', attempt: expect.stringContaining('the attempt to connect it just now failed') } })
    }
    expect(Date.now() - at).toBeLessThan(2_000 * SLOW)
    expect(r.tunnel.opens).toBe(opens + 1)
  })

  it('may start another once the window has passed', async () => {
    const r = await rig({ deps: { callWindowMs: 50 } })
    await drop(r, { sshAnswers: false })
    const opens = r.tunnel.opens
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false })
    await quietFor(80)
    r.tunnel.unreachable = false
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 2)
  })

  it('starts no attempt with Auto reconnect off, and answers as not connected, as before', async () => {
    const r = await rig({ autoReconnect: false })
    await drop(r, { sshAnswers: true })
    const opens = r.tunnel.opens
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', waitsForPerson: true } })
    expect((await r.reader.projects()).away).toEqual([expect.objectContaining({ machineId: 'm1', said: expect.objectContaining({ fact: 'away', waitsForPerson: true }) })])
    await quietFor(100)
    expect(r.tunnel.opens).toBe(opens)
    expect(r.hub.row().status).not.toBe('connected')
  })

  it('starts none for a machine the person disconnected', async () => {
    const r = await rig()
    await r.hub.call('machines.disconnect', { machineId: 'm1' })
    const opens = r.tunnel.opens
    expect(await r.reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', waitsForPerson: true } })
    expect(r.tunnel.opens).toBe(opens)
  })

  it("connects the machine for a call through the router with no window behind it, and not for a window's", async () => {
    const r = await rig()
    await drop(r, { sshAnswers: true })
    const opens = r.tunnel.opens
    await expect(r.hub.router.handle('agents.interrupt', { sessionId: 'm1.w1' }, { client: 1 })).rejects.toThrow('not reachable right now')
    await quietFor(100)
    expect(r.tunnel.opens).toBe(opens)
    await expect(r.hub.router.handle('agents.interrupt', { sessionId: 'm1.w1' })).resolves.toEqual({ ok: true })
    expect(r.tunnel.opens).toBe(opens + 1)
  })
})

describe('whether a link comes back by itself is read from what is planned (#3541)', () => {
  const HOUR_MS = 3_600_000
  const saidToWait = (hub: Awaited<ReturnType<typeof hubHost>>) =>
    hub.events.flatMap((e) => (e.type === 'machine_status' && !e.machine.reach.reachable && e.machine.reach.waitsForPerson ? [`${e.machine.status}: ${e.machine.error}`] : []))

  async function refused(o: { autoReconnect: boolean }) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-app', path: folder(), name: 'app' })
    seedSession(remoteStore, 'p-app', 'w1', 'worker', 'ext-w1')
    const remote = await remoteHost(remoteStore)
    const hub = await hubHost(() => lineFor(remote.port), { autoReconnect: o.autoReconnect, deps: { retryMs: [HOUR_MS, HOUR_MS], callWaitMs: HOUR_MS, attemptWaitMs: HOUR_MS } })
    await eventually(() => hub.row().status === 'connected')
    const withdraw = () => {
      for (const ws of (remote.server as unknown as { clients: Set<{ close(code: number, reason: string): void }> }).clients) ws.close(4001, 'credential withdrawn')
    }
    withdraw()
    await eventually(() => hub.tunnel().opens === 2 && hub.row().status === 'connected')
    withdraw()
    await eventually(() => hub.row().status === 'refused')
    return { hub, remote, reader: linkedReader(() => hub.links.all(), (method, params) => hub.call(method, params)) }
  }

  it('a refused link with Auto reconnect off waits for the person: the row says so, and a call is answered at once and connects nothing', async () => {
    const { hub, reader } = await refused({ autoReconnect: false })
    expect(hub.row().reach).toEqual({ reachable: false, waitsForPerson: true })
    expect(saidToWait(hub)).toEqual(["refused: Laptop withdrew this computer's credential there"])
    expect(await reader.read('m1.w1', 1)).toMatchObject({ ok: false, said: { fact: 'away', waitsForPerson: true } })
    expect(hub.tunnel().opens).toBe(2)
    await hub.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.row().status === 'connected')
  })

  it('with Auto reconnect on no window hears that it does, refused or unanswered, and two calls at the same moment in the pause make one attempt between them', async () => {
    const { hub, remote, reader } = await refused({ autoReconnect: true })
    expect(hub.row().reach).toEqual({ reachable: false })
    expect(hub.tunnel().opens).toBe(2)
    expect(await Promise.all([reader.read('m1.w1', 1), reader.read('m1.w1', 1)])).toMatchObject([{ ok: true }, { ok: true }])
    expect(hub.tunnel().opens).toBe(3)
    await remote.server.close()
    await eventually(() => /; asking the machine again$/.test(hub.row().error ?? ''), 30_000)
    hub.tunnel().drop()
    expect(hub.row().error).toMatch(/ended \(ssh exited\); reconnecting$/)
    expect(saidToWait(hub)).toEqual([])
  })

  it('Auto reconnect switched off while the machine works on its data drops the planned attempt and says so; switched on, it connects', async () => {
    const remote = await remoteHost()
    let busy = true
    const hub = await hubHost(() => lineFor(remote.port, busy ? { hostRunning: false, starting: { doing: 'copy', step: 76, bytes: 1, since: Date.now() } } : {}), { deps: { retryMs: [HOUR_MS, HOUR_MS] } })
    await eventually(() => hub.row().status === 'starting' && hub.row().error !== null)
    busy = false
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
    expect(hub.row()).toMatchObject({ status: 'unreachable', error: 'Centralu on Laptop was not ready yet; press Reconnect to try again', reach: { reachable: false, waitsForPerson: true } })
    expect(hub.tunnel().opens).toBe(1)
    hub.events.length = 0
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: true })
    await eventually(() => hub.row().status === 'connected')
    expect(saidToWait(hub)).toEqual([])
  })
})

describe('what the person asks while an attempt runs is done once it ends (#3558)', () => {
  it('Auto reconnect switched on while an attempt only reads versions: that attempt opens the link', async () => {
    const remote = await remoteHost()
    let line = lineFor(remote.port, { protocolVersion: PROTOCOL_VERSION + 1 })
    const hub = await hubHost(() => line, { autoReconnect: false, deps: { versionsRetryMs: 100 } })
    await eventually(() => hub.row().status === 'versions_differ')
    hub.tunnel().openMs = 200 * SLOW
    line = lineFor(remote.port)
    await eventually(() => hub.row().status === 'connecting')
    const opens = hub.tunnel().opens
    await hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: true })
    await eventually(() => hub.row().status === 'connected')
    expect(hub.tunnel().opens).toBe(opens)
  })

  async function ending(answers: boolean) {
    const remote = await remoteHost()
    const end: { open?: () => void; close?: () => void; closing?: boolean } = {}
    const hub = await hubHost(() => lineFor(remote.port), {
      autoReconnect: false,
      tunnel: (line) => {
        const t = new ControlledTunnel(line)
        return Object.assign(t, {
          open: async () => {
            if (++t.opens > 1) return directTunnel(line).open()
            await new Promise<void>((resolve) => (end.open = resolve))
            if (!answers) throw new Error('The link to laptop was closed')
            return directTunnel(line).open()
          },
          close: async () => {
            if (++t.closes !== 2 || !answers) return
            end.closing = true
            await new Promise<void>((resolve) => (end.close = resolve))
          },
        })
      },
    })
    await hub.call('machines.disconnect', { machineId: 'm1' })
    hub.events.length = 0
    const connect = () => hub.call('machines.reconnect', { machineId: 'm1' })
    const told = () => hub.events.flatMap((e) => (e.type === 'machine_status' ? [e.machine.status] : []))
    const links = () => (remote.server as unknown as { clients: Set<unknown> }).clients.size
    return { hub, end, connect, told, links }
  }

  it.each<[string, boolean, (r: Awaited<ReturnType<typeof ending>>) => Promise<unknown>]>([
    ['then fails', false, async ({ connect, end }) => (await connect(), end.open!())],
    ['then gets its answer', true, async ({ connect, end }) => (await connect(), end.open!(), await eventually(() => end.closing), end.close!())],
    ['already closes its tunnel', true, async ({ connect, end }) => (end.open!(), await eventually(() => end.closing), await connect(), end.close!())],
  ])('Connect right after Disconnect, with Auto reconnect off and an old attempt that %s: a new attempt makes the one link', async (_what, answers, press) => {
    const r = await ending(answers)
    await press(r)
    await eventually(() => r.hub.row().status === 'connected')
    expect(r.hub.tunnel().opens).toBe(2)
    expect(r.links()).toBe(1)
    expect(new Set(r.told())).toEqual(new Set(['connecting', 'connected']))
  })

  it('what was asked last before the old attempt has ended is what holds', async () => {
    type Rig = Awaited<ReturnType<typeof ending>>
    const connect = (r: Rig) => r.connect()
    const disconnect = (r: Rig) => r.hub.call('machines.disconnect', { machineId: 'm1' })
    const switchOff = (r: Rig) => r.hub.call('machines.setAutoReconnect', { machineId: 'm1', autoReconnect: false })
    const leave = (r: Rig) => r.hub.links.stop()
    const operate = async (r: Rig) => {
      const link = r.hub.links.get('m1')!.link
      link.openForOperation()
      void link.hold().then(() => link.release() && !link.stopped && link.reconnect())
    }
    for (const [asked, status, opens] of [
      [[connect, disconnect], 'disconnected', 1],
      [[connect, leave, connect], 'connecting', 1],
      [[leave, connect], 'disconnected', 1],
      [[connect, connect], 'connected', 2],
      [[connect, switchOff], 'connected', 2],
      [[connect, disconnect, connect], 'connected', 2],
      [[operate], 'connected', 2],
    ] as const) {
      const r = await ending(false)
      for (const ask of asked) await ask(r)
      r.end.open!()
      await eventually(() => r.hub.row().status === status)
      await quietFor(50)
      expect([r.hub.row().status, r.hub.tunnel().opens, r.links()]).toEqual([status, opens, opens - 1])
    }
  })
})

describe('an answer that a machine could not be reached says what was tried, once (#1532)', () => {
  async function rig() {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-app', path: checkout('git@github.com:me/app.git'), name: 'app-checkout' })
    seedSession(remoteStore, 'p-app', 'w1', 'worker', 'ext-w1')
    const remote = await remoteHost(remoteStore)
    const hubStore = new Store()
    hubStore.projects.addProject({ id: 'p-hub', path: checkout('https://github.com/me/app'), name: 'app' })
    seedSession(hubStore, 'p-hub', 'h1', 'worker', 'ext-h1')
    const hub = await hubHost(() => lineFor(remote.port), { store: hubStore, deps: { retryMs: [60_000, 300_000] } })
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    wireHostMail(hub.mgr, hubStore)
    await eventually(() => hub.row().status === 'connected')
    hub.tunnel().unreachable = true
    hub.tunnel().drop()
    await eventually(() => hub.row().status === 'unreachable')
    return { hub, remote }
  }
  const times = (text: string, part: string) => text.split(part).length - 1

  it('start_agent with the machine says it is not reachable and why, in one sentence', async () => {
    const { hub } = await rig()
    const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Laptop' })
    expect(r).toMatchObject({ state: 'refused', text: expect.stringContaining('Laptop is not reachable right now; the attempt to connect it just now failed: ') })
    const error = (r as { text: string }).text
    expect(error).toContain('Operation timed out')
    expect(error).not.toContain('cannot be reached (')
    expect(times(error, 'not reachable right now')).toBe(1)
  })

  it("the router's refusal carries the reason too, whether the window or the host asks", async () => {
    const { hub } = await rig()
    await expect(hub.router.handle('agents.interrupt', { sessionId: 'm1.w1' })).rejects.toThrow('not reachable right now; the attempt to connect it just now failed')
    const refusal = await hub.router.handle('agents.interrupt', { sessionId: 'm1.w1' }, { client: 1 }).catch((e: Error) => e.message)
    expect(refusal).toMatch(/^Laptop is not reachable right now; the attempt to connect it just now failed: .*Operation timed out.*; this works again once its link is back$/)
    expect(times(refusal as string, 'not reachable right now')).toBe(1)
  })
  it('start_agent on a machine that is up does not wait on another that is down, nor try it', async () => {
    const { hub } = await rig()
    const desk: RoutedMachine = {
      id: 'm2',
      name: 'Desk',
      q: new Qualifier('m2'),
      reachable: true,
      call: async (method) => {
        if (method === 'projects.list') return []
        throw new Error(`Unknown method: ${method}`)
      },
      lastKnown: () => null,
      askList: (_kind, ask) => ask(),
      hides: () => false,
    }
    hub.mgr.late.reader.set(linkedReader(() => [...hub.links.all(), desk], (method, params) => hub.call(method, params)))
    hub.tunnel().openMs = 5_000 * SLOW
    const opens = hub.tunnel().opens
    const at = Date.now()
    const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Desk' })
    expect(r).toMatchObject({ state: 'refused', text: expect.stringContaining('Desk could not do it') })
    expect(Date.now() - at).toBeLessThan(2_000 * SLOW)
    expect(hub.tunnel().opens).toBe(opens)
  })

})

describe('a bare project name that only a down machine holds (#1547)', () => {
  async function rig(o: { deskHas?: string; dead?: boolean } = {}) {
    const named = (name: string) => {
      const dir = join(folder(), name)
      mkdirSync(dir)
      return dir
    }
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-new', path: named('newproj'), name: 'newproj', trusted: true })
    const remote = await pairRemoteHost(0, remoteStore, { version: APP_VERSION, mail: true })
    const hubStore = new Store()
    hubStore.projects.addProject({ id: 'p-hub', path: named('hubapp'), name: 'hubapp' })
    hubStore.projects.addProject({ id: 'p-site', path: named('site'), name: 'site', trusted: true })
    seedSession(hubStore, 'p-hub', 'h1', 'worker', 'ext-h1')
    seedSession(hubStore, null, 'orch', 'orchestrator', 'ext-orch')
    const hub = await hubHost(() => lineFor(remote.port), {
      store: hubStore,
      tunnel: (line) => Object.assign(new ControlledTunnel(line), { unreachable: true }),
      deps: { retryMs: [60_000, 300_000], hubSelf: () => ({ id: hubSelfId(hubStore), name: 'Hub mac' }), hubMail: true },
    })
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    wireHostMail(hub.mgr, hubStore)
    await eventually(() => hub.row().status === 'away')
    hub.tunnel().unreachable = false
    const deskLists = { count: 0 }
    const desk: RoutedMachine = {
      id: 'm2',
      name: 'Desk',
      q: new Qualifier('m2'),
      reachable: true,
      call: async (method) => {
        if (method === 'projects.list') deskLists.count++
        if (method === 'projects.list') return o.deskHas ? [{ id: 'p-d', name: o.deskHas, path: '/srv/d', defaultTool: null }] : []
        throw new Error(`Unknown method: ${method}`)
      },
      lastKnown: () => null,
      askList: (_kind, ask) => ask(),
      hides: () => false,
    }
    let deadWaits = 0
    const dead: RoutedMachine = {
      ...desk,
      id: 'm3',
      name: 'Dead',
      q: new Qualifier('m3'),
      reachable: false,
      attemptUnderWay: true,
      callWindowMs: 15_000,
      settled: async () => {
        deadWaits++
        await quietFor(400 * SLOW)
      },
      reachForCall: async () => {
        deadWaits++
        await quietFor(400 * SLOW)
      },
      lastKnown: () => null,
    }
    hub.mgr.late.reader.set(linkedReader(() => [...hub.links.all(), desk, ...(o.dead ? [dead] : [])], (method, params) => hub.call(method, params)))
    return { hub, remote, opens: hub.tunnel().opens, deskLists, deadWaits: () => deadWaits }
  }

  it('sessions create by the bare name tries it too', async () => {
    const { hub, opens, remote } = await rig()
    const r = await hub.mgr.assistantSlot.runCentraluTool('orch', 'sessions', { action: 'create', args: { project: 'newproj', task: 'say hello' } })
    expect(r).toMatchObject({ text: 'Not started: its task did not go: that computer is not linked to this computer now.' })
    expect(hub.tunnel().opens).toBe(opens + 1)
    expect(remote.mgr.table.listSessions().filter((s) => s.projectId === 'p-new')).toHaveLength(1)
  })

  it('sessions create names the machine it could not ask', async () => {
    const { hub } = await rig()
    hub.tunnel().unreachable = true
    const r = await hub.mgr.assistantSlot.runCentraluTool('orch', 'sessions', { action: 'create', args: { project: 'newproj', task: 'say hello' } })
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/Laptop.*not reachable right now/) })
    expect(r.text).toContain('may be missing')
  })

  it('sessions create takes a project of this computer by its name in another case, trying no machine', async () => {
    const { hub, opens } = await rig()
    hub.tunnel().openMs = 5_000 * SLOW
    const at = Date.now()
    expect(await hub.mgr.assistantSlot.runCentraluTool('orch', 'sessions', { action: 'create', args: { project: 'Site', task: 'say hello' } })).toMatchObject({ text: expect.stringMatching(/^Started /) })
    expect(Date.now() - at).toBeLessThan(2_000 * SLOW)
    expect(hub.tunnel().opens).toBe(opens)
  })

  it('a project of this computer waits on no down machine and tries none', async () => {
    const { hub, opens } = await rig()
    hub.tunnel().openMs = 5_000 * SLOW
    const at = Date.now()
    expect(await hub.mgr.assistantSlot.runCentraluTool('orch', 'sessions', { action: 'create', args: { project: 'site', task: 'say hello' } })).toMatchObject({ text: expect.stringMatching(/^Started /) })
    expect(Date.now() - at).toBeLessThan(2_000 * SLOW)
    expect(hub.tunnel().opens).toBe(opens)
  })
})
