import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { Links } from '../machines/machines.test-helpers.js'
import { fakeRegistry } from './fake-registry.test-helpers.js'
import { DirectTunnel, type ConnectionLine, type HostStart } from './tunnel.js'
import { NodeTooOld } from './node-floor.js'
import { switchStatusCommand } from '../machines/machines.test-helpers.js'
import { storeMirror, storeRegistry } from './stored.js'
import { cleanups, nothingOwed, runCleanups } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { MAIL_SWITCH } from '../mail/mail.test-helpers.js'
import { RELEASE, remoteHost, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

const flags = vi.hoisted(() => ({ floorBroken: false }))
vi.mock('../machines/install.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../machines/machines.test-helpers.js')>()
  return {
    ...actual,
    nodeFloor: () => {
      if (flags.floorBroken) throw new Error('centralu-package.json is missing from this host')
      return actual.nodeFloor()
    },
  }
})

afterEach(runCleanups)

describe('machines.install (#82)', () => {
  it('installs the hub’s version through the machine’s own shell, step by step, and refuses where it cannot', async () => {
    const reg = await fakeRegistry(['centralu', '@centralu/linux-x64'].map((name) => ({ name, version: RELEASE, files: { 'package.json': '{}' } })))
    cleanups.push(() => reg.close())
    const runs: string[] = []
    const answers = [
      'motd\nCENTRALU-PREFLIGHT os=Linux arch=x86_64 glibc=2.39 musl=0 freeKb=99999999 tar=1 gzip=1 fetch=curl sha=sha256sum\n',
      'CENTRALU-INSTALL node ok\n',
      `CENTRALU-INSTALL done ${JSON.stringify({ current: { version: RELEASE, node: '24.21.0' }, previous: { version: '0.0.1', node: '24.21.0' }, removed: ['0.0.0'], left: [] })}\n`,
    ]
    const tunnel = Object.assign(new DirectTunnel(() => lineFor(1)), { exec: async (cmd: string) => ({ code: 0, stderr: '', stdout: answers[runs.push(cmd) - 1] ?? '' }) })
    const installer = { runtime: () => ({ node: { version: '24.21.0', archives: { 'linux-x64': { file: 'node-v24.21.0-linux-x64.tar.gz', sha256: 'a'.repeat(64) } } } }), script: () => '// the installer', registry: { registry: reg.url } }
    const hub = await hubHost(() => lineFor(1), new Store(), true, { tunnelFor: () => tunnel, installer })
    const u = await ui(hub.port)
    const r = await u.call('machines.install', { machineId: 'm1' })
    expect(r).toMatchObject({ machine: { id: 'm1' }, current: { version: RELEASE }, previous: { version: '0.0.1' }, removed: ['0.0.0'] })
    expect(runs).toHaveLength(3)
    expect(runs.every((c) => c.startsWith('printf %s '))).toBe(true)
    expect(Buffer.from(runs[2]!.split(' ')[2]!, 'base64').toString('utf8')).toContain('/node/v24.21.0/bin/node')
    await expect(u.call('machines.install', { machineId: 'nope' })).rejects.toThrow(/No linked machine/)
    const dev = await hubHost(() => lineFor(1), new Store(), true, { tunnelFor: () => tunnel, installer, hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: true } })
    const devUi = await ui(dev.port)
    await expect(devUi.call('machines.install', { machineId: 'm1' })).rejects.toThrow(/development build is not published/)
    expect(runs).toHaveLength(3)
  })
})

describe('a machine whose Node is below the floor (#699)', () => {
  const PINNED = '24.21.0'
  const OLD = { managed: false, current: null, previous: null, node: '22.12.0' }
  const MANAGED = { managed: true, current: { version: RELEASE, node: PINNED }, previous: null, node: PINNED }

  async function linkTo(o: {
    startHost: (n: number) => Promise<HostStart>
    line?: Partial<ConnectionLine>
    dev?: boolean
    remote?: { shell: 'posix'; command?: string }
    failInstall?: boolean
    later?: string[]
  }) {
    const reg = await fakeRegistry(['centralu', '@centralu/linux-x64'].map((name) => ({ name, version: RELEASE, files: { 'package.json': '{}' }, protocolVersion: PROTOCOL_VERSION })))
    cleanups.push(() => reg.close())
    const remote = await remoteHost()
    const runs: string[] = []
    const calls: string[] = []
    let installed = false
    let running = false
    let starts = 0
    let opens = 0
    const answers = [
      'CENTRALU-PREFLIGHT os=Linux arch=x86_64 glibc=2.39 musl=0 freeKb=99999999 tar=1 gzip=1 fetch=curl sha=sha256sum\n',
      'CENTRALU-INSTALL node ok\n',
      `CENTRALU-INSTALL done ${JSON.stringify({ current: { version: RELEASE, node: PINNED }, previous: null, removed: [], left: [] })}\n`,
    ]
    const tunnel = Object.assign(new DirectTunnel(() => (opens++, lineFor(remote.port, { hostRunning: running, install: installed ? MANAGED : OLD, ...o.line }))), {
      exec: async (cmd: string) => {
        if (cmd === switchStatusCommand(o.remote ?? { shell: 'posix' })) return { code: 0, stderr: '', stdout: '{"v":1,"switchStatus":null}\n' }
        runs.push(cmd)
        if (o.failInstall) return { code: 1, stderr: 'curl: (6) Could not resolve host', stdout: '' }
        const i = runs.length - 1
        if (i >= 3) {
          const out = o.later?.[i - 3] ?? ''
          if (out.includes('uninstalled')) {
            installed = false
            running = false
          }
          return { code: 0, stderr: '', stdout: out }
        }
        installed = runs.length >= 3
        return { code: 0, stderr: '', stdout: answers[i] ?? '' }
      },
      startHost: async () => {
        calls.push(installed ? 'managed' : 'system')
        const r = await o.startHost(++starts)
        running = true
        return r
      },
    })
    const store = new Store()
    storeRegistry(store).add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: o.remote ?? { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
    const logs: string[] = []
    const links = new Links({
      mailSwitch: MAIL_SWITCH,
      hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: o.dev === true },
      broadcast: () => {},
      terminal: () => {},
      mirror: storeMirror(store),
      ...nothingOwed(),
      registry: storeRegistry(store),
      tunnelFor: () => tunnel,
      log: (l) => void logs.push(l),
      retryMs: [50, 200],
      client: { maxBackoffMs: 100 },
      installer: { runtime: () => ({ node: { version: PINNED, archives: { 'linux-x64': { file: `node-v${PINNED}-linux-x64.tar.gz`, sha256: 'a'.repeat(64) } } } }), script: () => '// the installer', registry: { registry: reg.url } },
    })
    cleanups.push(() => links.stop())
    links.start()
    const retried = async () => {
      const at = opens
      await eventually(() => opens >= at + 2)
    }
    return { links, runs, calls, logs, row: () => links.list()[0]!, starts: () => starts, retried }
  }

  it('installs once: a host that still fails under the Node it installed is reported as it is', async () => {
    const l = await linkTo({
      startHost: async () => {
        throw new NodeTooOld('centralu serve exited (3221225477) before its host answered', 'crashed', null)
      },
    })
    await eventually(() => l.calls.length >= 2 && l.row().status === 'not_running')
    expect(l.row().error).toBe('Centralu could not be started on Remote box: centralu serve exited (3221225477) before its host answered')
    await eventually(() => l.row().status === 'stopped')
    await l.retried()
    expect(l.runs).toHaveLength(3)
    expect(l.row().error).toMatch(/did not stay up \(3 starts within 10 minutes\).*\(the last start: centralu serve exited \(3221225477\) before its host answered\)\. Start tries again$/)
  })

  it('does not blame a Node at or above the floor for a crash, and installs nothing', async () => {
    const l = await linkTo({
      line: { install: { managed: false, current: null, previous: null, node: '22.20.0' } },
      startHost: async () => {
        throw new NodeTooOld('centralu serve exited (3221225477) before its host answered', 'crashed', null)
      },
    })
    await eventually(() => l.row().status === 'not_running')
    expect(l.row().error).toBe('Centralu could not be started on Remote box: centralu serve exited (3221225477) before its host answered')
    expect(l.runs).toHaveLength(0)
  })

  it('installs the pinned Node before it tries to start a host under the old one, and says so in one sentence', async () => {
    const l = await linkTo({ startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => l.row().status === 'connected')
    expect(l.calls).toEqual(['managed'])
    expect(l.runs).toHaveLength(3)
    const note = 'Centralu installed its own Node 24.21.0 on Remote box, because the Node on Remote box (22.12.0) is older than 22.14.0, the oldest Centralu runs on.'
    expect(l.row().hostStarted?.note).toBe(note)
    expect(l.logs.join('\n')).toContain(note)
  })

  it('does the same when the machine’s launcher refuses its Node, naming the one it found', async () => {
    const l = await linkTo({
      line: { install: undefined },
      startHost: async (n) => {
        if (n === 1) throw new NodeTooOld('centralu serve needs Node 22.14.0 or newer and this is Node 22.13.1', 'refused', '22.13.1')
        return { how: 'detached', note: null }
      },
    })
    await eventually(() => l.row().status === 'connected')
    expect(l.calls).toEqual(['system', 'managed'])
    expect(l.row().hostStarted?.note).toBe('Centralu installed its own Node 24.21.0 on Remote box, because the Node on Remote box (22.13.1) is older than 22.14.0, the oldest Centralu runs on.')
  })

  it('switches too when the host crashed at startup (exit 3221225477) under a Node it cannot name', async () => {
    let n = 0
    const l = await linkTo({
      line: { install: undefined },
      startHost: async () => {
        if (++n === 1) throw new NodeTooOld('centralu serve exited (3221225477) before its host answered', 'crashed', null)
        return { how: 'detached', note: null }
      },
    })
    await eventually(() => l.row().status === 'connected')
    expect(l.calls).toEqual(['system', 'managed'])
    expect(l.row().hostStarted?.note).toBe('Centralu installed its own Node 24.21.0 on Remote box, because Centralu crashed on start under the Node on Remote box, and 22.14.0 is the oldest Centralu runs on.')
  })

  it('tries a failing install once, not at every retry (each one is a download)', async () => {
    const l = await linkTo({ failInstall: true, startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => l.row().status === 'not_running')
    await l.retried()
    expect(l.runs).toHaveLength(1)
    expect(l.row().error).toMatch(/older than 22\.14\.0[\s\S]*installing it failed/)
    expect(l.calls).toEqual([])
  })

  it('treats the floor as unknown when this host’s copy of it is missing: no machine is judged, and the log says so', async () => {
    flags.floorBroken = true
    cleanups.push(() => void (flags.floorBroken = false))
    const l = await linkTo({ startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => l.row().status === 'connected')
    expect(l.runs).toHaveLength(0)
    expect(l.starts()).toBe(1)
    expect(l.logs.filter((x) => x.includes('the Node floor could not be read'))).toHaveLength(1)
  })

  it('does not put back what the person removed: after `machines.uninstall` a below-floor machine is named, not installed again', async () => {
    const l = await linkTo({ later: ['CENTRALU-NOT-FOUND\n', 'CENTRALU-NOT-FOUND\n', 'CENTRALU-INSTALL uninstalled\n'], startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => l.row().status === 'connected')
    expect(l.runs).toHaveLength(3)
    await l.links.uninstall('m1')
    await eventually(() => l.row().status === 'not_running')
    expect(l.row().error).toMatch(/older than 22\.14\.0[\s\S]*removed from there on request/)
    await l.retried()
    expect(l.runs).toHaveLength(6)
  })

  it('names the floor and asks for a Node update where it may not install: a development hub, or a command of the person’s own', async () => {
    const dev = await linkTo({ dev: true, startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => dev.row().status === 'not_running')
    expect(dev.row().error).toBe(
      'The Node on Remote box (22.12.0) is older than 22.14.0, the oldest Centralu runs on, and this computer did not install its own Node there (this development build is not published): update Node there, and Centralu starts again.',
    )
    expect(dev.runs).toHaveLength(0)
    expect(dev.calls).toEqual([])
    const own = await linkTo({ remote: { shell: 'posix', command: 'my-centralu' }, startHost: async () => ({ how: 'detached', note: null }) })
    await eventually(() => own.row().status === 'not_running')
    expect(own.row().error).toMatch(/older than 22\.14\.0[\s\S]*it runs a command of its own in place of centralu/)
    expect(own.runs).toHaveLength(0)
  })
})

describe('machines.install from a hub running a local build (#689)', () => {
  it('installs the release the local build was cut from, and says so; the row it leaves connects although the versions differ', async () => {
    const reg = await fakeRegistry(['centralu', '@centralu/linux-x64'].map((name) => ({ name, version: RELEASE, files: { 'package.json': '{}' }, protocolVersion: PROTOCOL_VERSION })))
    cleanups.push(() => reg.close())
    const remote = await remoteHost()
    const runs: string[] = []
    const answers = [
      'CENTRALU-PREFLIGHT os=Linux arch=x86_64 glibc=2.39 musl=0 freeKb=99999999 tar=1 gzip=1 fetch=curl sha=sha256sum\n',
      'CENTRALU-INSTALL node ok\n',
      `CENTRALU-INSTALL done ${JSON.stringify({ current: { version: RELEASE, node: '24.21.0' }, previous: null, removed: [], left: [] })}\n`,
    ]
    const tunnel = Object.assign(new DirectTunnel(() => lineFor(remote.port)), { exec: async (cmd: string) => ({ code: 0, stderr: '', stdout: answers[runs.push(cmd) - 1] ?? '' }) })
    const installer = { runtime: () => ({ node: { version: '24.21.0', archives: { 'linux-x64': { file: 'node-v24.21.0-linux-x64.tar.gz', sha256: 'a'.repeat(64) } } } }), script: () => '// the installer', registry: { registry: reg.url } }
    const local = `${RELEASE}.local.2`
    const logs: string[] = []
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, { tunnelFor: () => tunnel, installer, log: (l) => logs.push(l), hub: { version: local, protocolVersion: PROTOCOL_VERSION, dev: false } })
    const u = await ui(hub.port)
    const r = await u.call('machines.install', { machineId: 'm1' })
    expect(r).toMatchObject({ current: { version: RELEASE }, note: expect.stringContaining(`local build ${local}`) })
    const script = Buffer.from(runs[2]!.split(' ')[2]!, 'base64').toString('utf8')
    const params = JSON.parse(Buffer.from(/"\$f" "([A-Za-z0-9+/=]+)"/.exec(script)![1]!, 'base64').toString('utf8')) as { version: string; hub: string }
    expect(params.version).toBe(RELEASE)
    expect(logs.some((l) => l.includes(`installing the release it was cut from, ${RELEASE}`))).toBe(true)
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.versions).toMatchObject({ older: null, compatible: true })
  })
})

describe('machines.update never installs an older release than the remote runs (#689)', () => {
  it('refuses with the two versions named, and touches nothing there', async () => {
    const remote = await remoteHost(0, new Store(), { version: '9.0.0' })
    const ran: string[] = []
    const tunnel = Object.assign(new DirectTunnel(() => lineFor(remote.port, { version: '9.0.0' })), { exec: async (cmd: string) => (ran.push(cmd), { code: 0, stderr: '', stdout: '' }) })
    const installer = { runtime: () => ({ node: { version: '24.21.0', archives: {} } }), script: () => '// the installer', registry: {} }
    const hub = await hubHost(() => lineFor(remote.port, { version: '9.0.0' }), new Store(), true, { tunnelFor: () => tunnel, installer })
    await eventually(() => status(hub) === 'connected' && hub.links.list()[0]!.versions?.remote.version === '9.0.0')
    const u = await ui(hub.port)
    await expect(u.call('machines.update', { machineId: 'm1' })).rejects.toThrow(new RegExp(`Remote box runs Centralu 9\\.0\\.0, newer than ${RELEASE.replaceAll('.', '\\.')}.*would downgrade`))
    expect(ran).toEqual([])
    expect(hub.links.list()[0]!.operation).toBeNull()
  })

  it('takes a dev build put there from a commit (`<base>.local.N`, #1036) back to its own release: that is no downgrade', async () => {
    const dev = `${RELEASE}.local.3`
    const remote = await remoteHost(0, new Store(), { version: dev })
    const ran: string[] = []
    const tunnel = Object.assign(new DirectTunnel(() => lineFor(remote.port, { version: dev })), { exec: async (cmd: string) => (ran.push(cmd), { code: 0, stderr: '', stdout: '' }) })
    const installer = { runtime: () => ({ node: { version: '24.21.0', archives: {} } }), script: () => '// the installer', registry: {} }
    const hub = await hubHost(() => lineFor(remote.port, { version: dev }), new Store(), true, { tunnelFor: () => tunnel, installer })
    await eventually(() => status(hub) === 'connected' && hub.links.list()[0]!.versions?.remote.version === dev)
    expect(hub.links.list()[0]!.versions).toMatchObject({ older: null, compatible: true })
    const u = await ui(hub.port)
    await expect(u.call('machines.update', { machineId: 'm1' })).rejects.toThrow(/did not answer the install check/)
    expect(ran.length).toBe(1)
  })
})
