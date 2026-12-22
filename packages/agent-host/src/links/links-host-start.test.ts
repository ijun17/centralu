import { afterEach, describe, expect, it } from 'vitest'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { Links } from '../machines/machines.test-helpers.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { DirectTunnel, HostWorksOnStore, StartedNotServing, type ConnectionLine, type HostStart } from './tunnel.js'
import { storeMirror, storeRegistry } from './stored.js'
import { cleanups, nothingOwed, runCleanups } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { MAIL_SWITCH } from '../mail/mail.test-helpers.js'
import { RELEASE, remoteHost, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('a hub linked to another host (#82)', () => {
  describe('a remote host the link finds not running', () => {
    async function linkTo(start: () => Promise<HostStart>, exec?: (command: unknown) => Promise<{ code: number; stdout: string; stderr: string }>, over: Partial<ConnectionLine> = {}) {
      const remote = await remoteHost()
      let running = false
      let starts = 0
      const tunnel = Object.assign(new DirectTunnel(() => lineFor(remote.port, { hostRunning: running, ...over })), {
        startHost: async () => {
          starts++
          const r = await start()
          running = true
          return r
        },
        ...(exec ? { exec } : {}),
      })
      const store = new Store()
      const registry = storeRegistry(store)
      registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
      const statuses: string[] = []
      const logs: string[] = []
      const links = new Links({
        mailSwitch: MAIL_SWITCH,
        hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: false },
        broadcast: (e) => {
          if (e.type === 'machine_status') statuses.push(e.machine.status)
        },
        terminal: () => {},
        mirror: storeMirror(store),
        ...nothingOwed(),
        registry,
        tunnelFor: () => tunnel,
        log: (l) => void logs.push(l),
        retryMs: [50, 200],
        client: { maxBackoffMs: 100 },
      })
      cleanups.push(() => links.stop())
      links.start()
      return { links, statuses, logs, starts: () => starts }
    }

    it('says when the host runs only while the link is up, and why', async () => {
      const l = await linkTo(async () => ({ how: 'link_bound', note: 'Windows did not start Centralu through WMI (returned 2).' }))
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.links.list()[0]!.hostStarted).toMatchObject({ how: 'link_bound', note: /through WMI/ })
      expect(l.logs.join('\n')).toMatch(/its host runs only while this link is up: Windows did not start Centralu through WMI/)
    })

    async function restartable(
      o: {
        dieAfterHello?: boolean
        stopped?: () => ConnectionLine['stopped'] | undefined
        running?: () => number | null
        neverUp?: boolean
        crashAtBoot?: boolean
        asleep?: () => boolean
        extra?: Partial<MachineDeps>
      } = {},
    ) {
      let host: Awaited<ReturnType<typeof remoteHost>> | null = null
      let asks = 0
      let markCleared = false
      const starts: number[] = []
      const gaveUp: number[] = []
      const statuses: string[] = []
      const tunnel = Object.assign(
        new DirectTunnel(() => {
          if (o.asleep?.()) throw new Error('ssh could not reach box: ssh: connect to host box port 22: Operation timed out')
          asks++
          const port = host?.port ?? o.running?.() ?? null
          const stopped = port === null && !markCleared ? o.stopped?.() : undefined
          return lineFor(port ?? 1, { hostRunning: port !== null, ...(stopped ? { stopped } : {}) })
        }),
        {
          startHost: async (): Promise<HostStart> => {
            starts.push(performance.now())
            markCleared = true
            if (o.crashAtBoot) throw new StartedNotServing('centralu serve exited (1) before its host answered')
            if (!o.neverUp) host = await remoteHost()
            return { how: 'detached', note: null }
          },
        },
      )
      const store = new Store()
      const registry = storeRegistry(store)
      registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
      const links: Links = new Links({
        mailSwitch: MAIL_SWITCH,
        hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: false },
        broadcast: (e) => {
          if (e.type !== 'machine_status') return
          statuses.push(e.machine.status)
          if (o.dieAfterHello && e.machine.status === 'connected' && host) {
            const h = host
            host = null
            void h.close()
          }
        },
        terminal: () => {},
        mirror: storeMirror(store),
        ...nothingOwed(),
        registry,
        tunnelFor: () => tunnel,
        log: (l) => void (l.includes('asking the machine again') && gaveUp.push(performance.now())),
        retryMs: [50, 1_000],
        client: { maxBackoffMs: 5 },
        ...o.extra,
      })
      cleanups.push(() => links.stop())
      links.start()
      return { links, starts, gaveUp, statuses, asks: () => asks, row: () => links.list()[0]! }
    }

    it('starts a host that keeps stopping right after its hello at most three times, then says stopped and starts none until Start', async () => {
      const l = await restartable({ dieAfterHello: true })
      await eventually(() => l.row().status === 'stopped')
      expect(l.starts).toHaveLength(3)
      expect(l.row().error).toBe(
        'The Centralu hosts this computer started on Remote box did not stay up (3 starts within 10 minutes), so it starts no more by itself; serve.log and host.log in its data folder there say why. Start tries again',
      )
      const asked = l.asks()
      await eventually(() => l.asks() > asked)
      expect(l.starts).toHaveLength(3)
      expect(l.row().status).toBe('stopped')
      l.links.reconnect('m1')
      await eventually(() => l.starts.length === 4)
    })

    it('stays stopped past the ten minutes: the limit holds until the person’s Start, not until the starts age out', async () => {
      const l = await restartable({ dieAfterHello: true, extra: { restarts: { max: 3, windowMs: 1_500 } } })
      await eventually(() => l.row().status === 'stopped')
      const at = performance.now()
      const asked = l.asks()
      await eventually(() => l.asks() >= asked + 2 && performance.now() - at > 1_700)
      expect(l.starts).toHaveLength(3)
      expect(l.row().status).toBe('stopped')
    })

    it('counts a start at the person’s Start too: one whose hosts never answer is not started at every step for good', async () => {
      const l = await restartable({ stopped: () => ({ by: 'stop', at: 1 }), neverUp: true })
      await eventually(() => l.row().status === 'stopped')
      l.links.reconnect('m1')
      await eventually(() => /did not stay up \(3 starts/.test(l.row().error ?? ''))
      const asked = l.asks()
      await eventually(() => l.asks() > asked)
      expect(l.starts).toHaveLength(3)
    })

    it('counts a host that crashes at boot, before it ever answers, against the same limit', async () => {
      const l = await restartable({ crashAtBoot: true })
      await eventually(() => l.row().status === 'stopped')
      expect(l.starts).toHaveLength(3)
      expect(l.row().error).toMatch(/did not stay up \(3 starts within 10 minutes\)/)
    })

    it('stays stopped while it reads the line again and while the machine sleeps, and the Assistant’s plain reconnect starts nothing', async () => {
      let asleep = false
      const l = await restartable({ stopped: () => ({ by: 'stop', at: 1 }), asleep: () => asleep })
      await eventually(() => l.row().status === 'stopped')
      const from = l.statuses.length
      const asked = l.asks()
      await eventually(() => l.asks() >= asked + 2)
      expect(l.statuses.slice(from)).not.toContain('connecting')
      asleep = true
      await eventually(() => l.row().status === 'away')
      expect(l.links.startHeldBack('m1')).toMatch(/^Centralu was stopped on Remote box with `centralu serve --stop`/)
      l.links.reconnect('m1', { start: false })
      asleep = false
      await eventually(() => l.row().status === 'stopped')
      expect(l.starts).toEqual([])
      expect(l.links.startHeldBack('m1')).not.toBeNull()
      asleep = true
      await eventually(() => l.row().status === 'away')
      l.links.reconnect('m1')
      const tried = l.statuses.length
      await eventually(() => l.statuses.length > tried && l.row().status === 'away')
      asleep = false
      await eventually(() => l.row().status === 'stopped')
      expect(l.starts).toEqual([])
      l.links.reconnect('m1')
      await eventually(() => l.row().status === 'connected')
      expect(l.starts).toHaveLength(1)
      expect(l.links.startHeldBack('m1')).toBeNull()
    })

    it('starts the backoff over only once a host has stayed up a while, not at its hello', async () => {
      const l = await restartable({ dieAfterHello: true, extra: { restarts: { max: 10, windowMs: 60_000 } } })
      await eventually(() => l.starts.length >= 4)
      const waits = [1, 2].map((k) => l.starts[k + 1]! - l.gaveUp[k]!)
      expect(waits[0]).toBeGreaterThanOrEqual(95)
      expect(waits[1]).toBeGreaterThanOrEqual(190)
    })

    it('starts no host where the person stopped it, says so, and starts one at the person’s Start', async () => {
      let mark: ConnectionLine['stopped'] | undefined = { by: 'stop', at: 1 }
      const l = await restartable({ stopped: () => mark })
      await eventually(() => l.row().status === 'stopped')
      expect(l.row().error).toBe('Centralu was stopped on Remote box with `centralu serve --stop`, so this computer does not start it by itself. Start starts it there')
      mark = { by: 'quit', at: null }
      await eventually(() => /by quitting Centralu there/.test(l.row().error ?? ''))
      expect(l.starts).toEqual([])
      const asked = l.asks()
      l.links.get('m1')!.link.reconnect()
      await eventually(() => l.asks() > asked)
      expect(l.starts).toEqual([])
      l.links.reconnect('m1')
      await eventually(() => l.row().status === 'connected')
      expect(l.starts).toHaveLength(1)
    })

    it('a host the person started there again themselves is connected to, with no start of its own', async () => {
      let own: number | null = null
      const l = await restartable({ stopped: () => ({ by: 'stop', at: 1 }), running: () => own })
      await eventually(() => l.row().status === 'stopped')
      own = (await remoteHost()).port
      await eventually(() => l.row().status === 'connected')
      expect(l.starts).toEqual([])
    })

    it('a host that was there all along replays what it sent while the forward was dead, after the link read its line again', async () => {
      const remote = await remoteHost()
      let blocked = false
      const held = new Set<Socket>()
      const forward = createServer((c) => {
        if (blocked) return c.destroy()
        const r = connect(remote.port, '127.0.0.1')
        c.pipe(r)
        r.pipe(c)
        held.add(c)
        c.on('close', () => held.delete(c))
        c.on('error', () => r.destroy())
        r.on('error', () => c.destroy())
      })
      await new Promise<void>((r) => forward.listen(0, '127.0.0.1', () => r()))
      cleanups.push(() => new Promise<void>((r) => forward.close(() => r())))
      const hub = await hubHost(() => lineFor((forward.address() as AddressInfo).port))
      await eventually(() => status(hub) === 'connected')
      const u = await ui(hub.port)
      blocked = true
      for (const c of held) c.destroy()
      await eventually(() => /asking the machine again/.test(hub.links.list()[0]!.error ?? ''))
      remote.server.broadcast({ type: 'projects_changed' })
      blocked = false
      await eventually(() => status(hub) === 'connected')
      await eventually(() => u.events().some((e) => e.type === 'projects_changed'))
    })

    it('starts none while the host there works on its store, says it is starting and what it does, then starts or connects once it is done', async () => {
      const over: Partial<ConnectionLine> = { starting: { doing: 'copy', step: 76, bytes: 1, since: Date.now() } }
      const l = await linkTo(async () => ({ how: 'detached', note: null }), undefined, over)
      await eventually(() => l.links.list()[0]!.status === 'starting' && /is copying its data before an update/.test(l.links.list()[0]!.error ?? ''))
      await new Promise((r) => setTimeout(r, 300))
      expect(l.starts()).toBe(0)
      delete over.starting
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.starts()).toBe(1)
    })

    it('waits the same way when --detach answers that the host there is still at its work', async () => {
      let first = true
      const l = await linkTo(async () => {
        if (!first) return { how: 'detached', note: null }
        first = false
        throw new HostWorksOnStore('the host is updating its data for the new version', { doing: 'update', step: 76, bytes: 1, since: Date.now() })
      })
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.logs.some((x) => /could not be started/.test(x))).toBe(false)
      expect(l.statuses).not.toContain('not_running')
    })

    it('starts none while the machine runs a switch, says it is updating, then connects and says once how the switch ended', async () => {
      const sw: Record<string, unknown> = { id: 'switch-1903-0001', by: 'other-hub', to: { version: RELEASE, node: '24.21.0' }, keep: null, was: { current: null, previous: null }, step: 'stop', startedAt: Date.now() }
      const asked: string[] = []
      const l = await linkTo(
        async () => ({ how: 'detached', note: null }),
        async (cmd) => {
          asked.push(String(cmd))
          if (String(cmd).includes(' --seen ') || Buffer.from(/^printf %s (\S+) \|/.exec(String(cmd))?.[1] ?? '', 'base64').toString('utf8').includes(' --seen ')) sw.seen = true
          return { code: 0, stdout: `${JSON.stringify({ v: 1, switchStatus: sw })}\n`, stderr: '' }
        },
        { install: { managed: true, current: { version: RELEASE, node: '24.21.0' }, previous: null, node: '24.21.0' } },
      )
      await eventually(() => asked.length >= 2 && l.links.list()[0]!.status === 'updating')
      expect(l.starts()).toBe(0)
      expect(l.logs.filter((x) => x.includes('other-hub is switching the Centralu version there'))).toHaveLength(1)
      Object.assign(sw, { step: 'prune', outcome: 'done' })
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.starts()).toBe(1)
      expect(l.links.list()[0]!.switchNote).toBeNull()
      await eventually(() => sw.seen === true)
    })

    it('says once how a switch ended that this hub missed altogether, on the next reach', async () => {
      let sw: Record<string, unknown> | null = null
      const asked: string[] = []
      const install = { managed: true, current: { version: RELEASE, node: '24.21.0' }, previous: null, node: '24.21.0', lastSwitch: null as { id: string; ended: boolean; seen: boolean } | null }
      const l = await linkTo(
        async () => ({ how: 'detached', note: null }),
        async (cmd) => {
          const script = String(cmd) + Buffer.from(/^printf %s (\S+) \|/.exec(String(cmd))?.[1] ?? '', 'base64').toString('utf8')
          asked.push(script)
          if (sw && script.includes(' --seen ')) {
            sw.seen = true
            install.lastSwitch = { id: String(sw.id), ended: true, seen: true }
          }
          return { code: 0, stdout: `${JSON.stringify({ v: 1, switchStatus: sw })}\n`, stderr: '' }
        },
        { install },
      )
      await eventually(() => l.links.list()[0]!.status === 'connected')
      const reads = asked.length
      sw = { id: 'switch-1907-0002', by: 'other-hub', to: { version: RELEASE, node: '24.21.0' }, keep: null, was: { current: null, previous: null }, step: 'prune', startedAt: Date.now(), outcome: 'done' }
      install.lastSwitch = { id: 'switch-1907-0002', ended: true, seen: false }
      l.links.reconnect('m1')
      await eventually(() => l.links.list()[0]!.switchNote === `Remote box was updated to Centralu ${RELEASE} while this computer was away`)
      await eventually(() => sw.seen === true)
      const after = asked.length
      expect(after).toBeGreaterThan(reads)
      l.links.reconnect('m1')
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(asked.length).toBe(after)
    })

    it('starts it without asking, says so in the row and the log, and connects', async () => {
      const l = await linkTo(async () => ({ how: 'detached', note: null }))
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.starts()).toBe(1)
      expect(l.statuses).toContain('starting')
      expect(l.statuses).not.toContain('not_running')
      expect(l.links.list()[0]!.hostStarted).toMatchObject({ how: 'detached', note: null, at: expect.any(Number) })
      expect(l.logs.join('\n')).toMatch(/Remote box: no Centralu host is running there; starting one \(centralu serve --detach\)[\s\S]*Remote box: started its host; it keeps running after this link ends/)
    })

    it('starts a host again when the detached one died behind a forward that stayed up', async () => {
      let host = await remoteHost()
      let starts = 0
      let alive = true
      const tunnel = Object.assign(new DirectTunnel(() => lineFor(host.port, { hostRunning: alive })), {
        startHost: async (): Promise<HostStart> => {
          starts++
          host = await remoteHost()
          alive = true
          return { how: 'detached', note: null }
        },
      })
      const store = new Store()
      const registry = storeRegistry(store)
      registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
      const statuses: string[] = []
      const links = new Links({
        mailSwitch: MAIL_SWITCH,
        hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: false },
        broadcast: (e) => {
          if (e.type === 'machine_status') statuses.push(e.machine.status)
        },
        terminal: () => {},
        mirror: storeMirror(store),
        ...nothingOwed(),
        registry,
        tunnelFor: () => tunnel,
        retryMs: [50, 200],
        client: { maxBackoffMs: 100 },
      })
      cleanups.push(() => links.stop())
      links.start()
      await eventually(() => links.list()[0]!.status === 'connected')
      expect(starts).toBe(0)
      statuses.length = 0
      alive = false
      await host.close()
      await eventually(() => starts === 1 && links.list()[0]!.status === 'connected')
      expect(statuses).toEqual(expect.arrayContaining(['unreachable', 'starting', 'connected']))
    })

    it('reports a start that failed as not running, with the reason, and tries again later', async () => {
      let fail = true
      const l = await linkTo(async () => {
        if (fail) throw new Error('centralu serve exited (1) before its host answered')
        return { how: 'detached', note: null }
      })
      await eventually(() => l.links.list()[0]!.status === 'not_running')
      expect(l.links.list()[0]!.error).toBe('Centralu could not be started on Remote box: centralu serve exited (1) before its host answered')
      fail = false
      await eventually(() => l.links.list()[0]!.status === 'connected')
      expect(l.starts()).toBeGreaterThanOrEqual(2)
    })
  })
})
