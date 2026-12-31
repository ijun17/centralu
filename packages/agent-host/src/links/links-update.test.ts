import { afterEach, describe, expect, it, vi } from 'vitest'
import { MIN_SUPPORTED_VERSION, PROTOCOL_VERSION, type HostActivity } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { fakeRegistry } from './fake-registry.test-helpers.js'
import { RemoteClient } from './remote-client.js'
import { rpcError } from '../kernel/rpc-error.js'
import { DirectTunnel, type HostStart } from './tunnel.js'
import { verifierOf } from '../lifecycle/serve-credentials.js'
import { memoryUpdateFolder } from '../updates/updates.test-helpers.js'
import { cleanups, folder, runCleanups } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'
import { RELEASE, remoteHost, type Hub, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

function fakeSwitcher(h: { runs: string[]; stop: () => Promise<void>; start: () => Promise<unknown>; answers: (version: string) => boolean; log?: string; blind?: () => boolean }) {
  let state: Record<string, unknown> | null = null
  const out = (stdout: string) => ({ code: 0, stderr: '', stdout })
  return async (cmd: string): Promise<{ code: number; stderr: string; stdout: string } | null> => {
    const b64 = /^printf %s (\S+) \|/.exec(cmd)?.[1]
    const script = b64 ? Buffer.from(b64, 'base64').toString('utf8') : ''
    if (script.includes('serve --switch-status') && h.blind?.()) return { code: 255, stderr: 'ssh: connect to host box port 22: Connection timed out', stdout: '' }
    if (script.includes('serve --switch-status')) {
      const seen = / --seen (\S+)/.exec(script)?.[1]
      if (seen && state?.id === seen) state = { ...state, seen: true }
      return out(`${JSON.stringify({ v: 1, switchStatus: state })}\n`)
    }
    const raw = / serve --switch (\S+)/.exec(script)?.[1]
    if (!raw) return null
    const p = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { id: string; to: { version: string } }
    const at = { startedAt: Date.now(), wasRunning: true }
    await h.stop()
    h.runs.push('pointers')
    await h.start()
    if (h.answers(p.to.version)) {
      h.runs.push('prune')
      state = { ...p, ...at, step: 'prune', outcome: 'done', removed: [], left: [] }
    } else {
      h.runs.push('tail')
      await h.stop()
      h.runs.push('pointers')
      await h.start()
      state = { ...p, ...at, step: 'restart', outcome: 'put_back', why: 'it did not answer within 30 s', ...(h.log ? { log: h.log } : {}) }
    }
    return out(`${JSON.stringify({ v: 1, switch: { ok: true, id: p.id, pid: 1 } })}\n`)
  }
}

describe('machines.update through the link (#82)', () => {
  const NODE = '24.21.0'
  const classify = (cmd: string): string => {
    if (cmd.includes('serve --stop')) return 'stop'
    const b64 = /^printf %s (\S+) \|/.exec(cmd)?.[1]
    const script = b64 ? Buffer.from(b64, 'base64').toString('utf8') : ''
    if (script.includes('CENTRALU-PREFLIGHT')) return 'preflight'
    if (script.includes('say node ok')) return 'node'
    if (script.includes('host.log')) return 'tail'
    const arg = /"\$f" "([A-Za-z0-9+/=]+)"/.exec(script)?.[1]
    const p = arg ? (JSON.parse(Buffer.from(arg, 'base64').toString('utf8')) as { action?: string; activate?: boolean }) : null
    return p?.action ?? (p?.activate === false ? 'install_beside' : 'install')
  }

  async function setup(o: { startsVersion: string; busy?: boolean; noActivity?: boolean; unmanaged?: boolean; oldVersion?: string; before?: string; blind?: () => boolean; followMs?: number }) {
    const OLD_VERSION = o.oldVersion ?? MIN_SUPPORTED_VERSION
    const reg = await fakeRegistry(['centralu', '@centralu/host-linux-x64'].map((name) => ({ name, version: RELEASE, files: { 'package.json': '{}' } })))
    cleanups.push(() => reg.close())
    const activity: HostActivity = { working: o.busy === false ? 0 : 2, approvals: o.busy === false ? 0 : 1, questions: 0, background: 0, terminals: 1, commandRuns: 0 }
    const idle = () => Object.assign(activity, { working: 0, approvals: 0, questions: 0, background: 0 })
    let running = await remoteHost(0, new Store(), { version: OLD_VERSION, ...(o.noActivity ? {} : { activity: () => activity }) })
    let line = lineFor(running.port, { version: OLD_VERSION })
    const runs: string[] = []
    const old = { version: OLD_VERSION, node: NODE }
    const next = { version: RELEASE, node: NODE }
    const done = (o: unknown) => `CENTRALU-INSTALL done ${JSON.stringify(o)}\n`
    let hub: Hub | null = null
    const switcher = fakeSwitcher({
      runs,
      stop: async () => {
        runs.push('stop')
        await running.close()
        line = { ...line, hostRunning: false }
        expect(hub!.links.reconnect('m1').status).toBe('updating')
      },
      start: () => startHost(),
      answers: (version) => starts === version,
      log: 'host: the store was written by a newer Centralu',
      ...(o.blind ? { blind: o.blind } : {}),
    })
    const exec = async (cmd: string) => {
      const switched = await switcher(cmd)
      if (switched) return switched
      const kind = classify(cmd)
      runs.push(kind)
      const out = (stdout: string) => ({ code: 0, stderr: '', stdout })
      switch (kind) {
        case 'preflight':
          return out('CENTRALU-PREFLIGHT os=Linux arch=x86_64 glibc=2.39 musl=0 freeKb=99999999 tar=1 gzip=1 fetch=curl sha=sha256sum\n')
        case 'node':
          return out('CENTRALU-INSTALL node ok\n')
        case 'install_beside':
          return out(done({ installed: next, current: o.unmanaged ? null : old, previous: o.before ? { version: o.before, node: NODE } : null, removed: [], left: [] }))
        default:
          return out('')
      }
    }
    let starts = o.startsVersion
    const startHost = async (): Promise<HostStart> => {
      runs.push('start')
      running = await remoteHost(0, new Store(), { version: runs.includes('tail') ? OLD_VERSION : starts })
      line = lineFor(running.port, { version: running === null ? '' : runs.includes('tail') ? OLD_VERSION : starts })
      if (starts === RELEASE && !runs.includes('tail')) line = { ...line, install: { managed: true, current: next, previous: old, node: NODE } }
      else if (starts === OLD_VERSION) line = { ...line, install: { managed: true, current: old, previous: null, node: NODE } }
      return { how: 'detached', note: null }
    }
    const tunnel = Object.assign(
      new DirectTunnel(() => {
        runs.push('open')
        return line
      }),
      { exec, startHost },
    )
    const installer = { runtime: () => ({ node: { version: NODE, archives: { 'linux-x64': { file: `node-v${NODE}-linux-x64.tar.gz`, sha256: 'a'.repeat(64) } } } }), script: () => '// the installer', registry: { registry: reg.url } }
    hub = await hubHost(() => line, new Store(), true, { tunnelFor: () => tunnel, installer, switchPollMs: 20, activityPollMs: 50, ...(o.followMs ? { switchFollowMs: o.followMs } : {}) })
    const u = await ui(hub.port)
    await eventually(() => ['connected', 'versions_differ'].includes(status(hub)))
    return { hub, u, runs, activity, idle, setStarts: (v: string) => (starts = v) }
  }

  it('rolls back to the version before, which is older than this hub, and checks it by its connection line (measured 2026-10-11)', async () => {
    const before = MIN_SUPPORTED_VERSION
    const { hub, u, setStarts } = await setup({ startsVersion: RELEASE, busy: false, oldVersion: before })
    await u.call('machines.update', { machineId: 'm1' })
    await eventually(() => status(hub) === 'connected')
    setStarts(before)
    const r = await u.call('machines.rollback', { machineId: 'm1' })
    expect(r).toMatchObject({ current: { version: before } })
    await eventually(() => hub.links.list()[0]!.versions?.remote.version === before && status(hub) === 'connected')
  })

  it('leads back to the release a dev build was installed over, not to the dev build (#2215)', async () => {
    const { u } = await setup({ startsVersion: RELEASE, busy: false, oldVersion: `${MIN_SUPPORTED_VERSION}.local.1`, before: MIN_SUPPORTED_VERSION })
    expect(await u.call('machines.update', { machineId: 'm1' })).toMatchObject({ current: { version: RELEASE }, previous: { version: MIN_SUPPORTED_VERSION } })
  })

  it('says how an update it could not follow ended, once, on the next reach of the machine', async () => {
    let blind = true
    const { hub, u } = await setup({ startsVersion: RELEASE, busy: false, blind: () => blind, followMs: 300 })
    await expect(u.call('machines.update', { machineId: 'm1' })).rejects.toThrow(
      'The update of Remote box could not be followed to its end from this computer; how it ended is shown once Remote box is reached again',
    )
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.switchNote).toBeNull()
    blind = false
    hub.links.reconnect('m1')
    await eventually(() => hub.links.list()[0]!.switchNote === `Remote box was updated to Centralu ${RELEASE} while this computer was away`)
    hub.links.reconnect('m1')
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.switchNote).toBe(`Remote box was updated to Centralu ${RELEASE} while this computer was away`)
  })

  it.each([
    { previous: '0.1.0-beta.114', refused: true },
    { previous: MIN_SUPPORTED_VERSION, refused: false },
  ])('offers a rollback to $previous, or refuses it because this computer would no longer connect ($refused) (#3326)', async ({ previous, refused }) => {
    const { hub, u, runs } = await setup({ startsVersion: RELEASE, busy: false, oldVersion: previous })
    expect(hub.links.installRefusal('m1', 'rollback')).toBe('There is no earlier version installed on Remote box to go back to')
    expect(hub.links.installRefusal('m1', 'uninstall')).toBe('Nothing this computer installed is on Remote box')
    await u.call('machines.update', { machineId: 'm1' })
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]).toMatchObject({ install: { previous: { version: previous } }, rollbackRefused: refused })
    if (!refused) return expect(hub.links.installRefusal('m1', 'rollback')).toBeNull()
    const ran = runs.length
    await expect(u.call('machines.rollback', { machineId: 'm1' })).rejects.toThrow(
      `Remote box cannot go back to Centralu ${previous}: it is older than ${MIN_SUPPORTED_VERSION}, the oldest this computer works with, so the two could no longer connect.`,
    )
    expect(runs.slice(ran).filter((k) => k !== 'open')).toEqual([])
    expect(hub.links.list()[0]!.versions?.remote.version).toBe(RELEASE)
  })

  it('says why it cannot tell what runs there as the read saw it, not as the computer was before (#3474)', async () => {
    const { hub } = await setup({ startsVersion: RELEASE })
    const link = hub.links.get('m1')!
    const asked = RemoteClient.prototype.call
    let fails: Error = rpcError('late', 'internal', { data: { reason: 'no_answer', within: 5000 } })
    const spy = vi.spyOn(RemoteClient.prototype, 'call').mockImplementation(function (this: RemoteClient, method, ...rest) {
      return method === 'host.activity' ? Promise.reject(fails) : asked.call(this, method, ...rest)
    })
    cleanups.push(() => spy.mockRestore())
    expect(await link.activity()).toEqual({ activity: null, said: { fact: 'no_answer', computer: 'Remote box', within: 5000 } })
    fails = rpcError('gone', 'internal', { data: { reason: 'dropped' } })
    expect(await link.activity()).toEqual({ activity: null, said: { fact: 'dropped', computer: 'Remote box' } })
    await hub.links.disconnect('m1')
    expect(await link.activity()).toMatchObject({ activity: null, said: { fact: 'away', computer: 'Remote box', waitsForPerson: true } })
  })

  it('says what would stop, holds the link while the host is down, reports each step, and answers once the new version said hello', async () => {
    const { hub, u, runs, activity, idle } = await setup({ startsVersion: RELEASE })
    expect(await u.call('machines.activity', { machineId: 'm1' })).toEqual({ activity })
    expect(hub.links.list()[0]!.install).toBeNull()
    idle()
    const r = await u.call('machines.update', { machineId: 'm1' })
    expect(r).toMatchObject({ current: { version: RELEASE }, previous: { version: MIN_SUPPORTED_VERSION }, machine: { install: { managed: true, current: { version: RELEASE } } } })
    expect(r.machine.status).not.toBe('updating')
    expect(r.machine.operation).toBeNull()
    const between = runs.slice(runs.indexOf('stop'), runs.indexOf('start'))
    expect(between).toEqual(['stop', 'pointers'])
    expect(runs.filter((k) => k !== 'open')).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
    const steps = u
      .events()
      .filter((e) => e.type === 'machine_status' && e.machine.operation)
      .map((e) => e.machine.operation.step as string)
    expect([...new Set(steps)]).toEqual(['preflight', 'registry', 'node', 'centralu', 'stop', 'prune'])
    expect(u.events().some((e) => e.type === 'machine_status' && e.machine.status === 'updating')).toBe(true)
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.operation).toBeNull()
  })

  it('puts the old version back when the host that answers is not the new one, and says so', async () => {
    const { hub, u, runs } = await setup({ startsVersion: '0.1.0-beta.150', busy: false })
    await expect(u.call('machines.update', { machineId: 'm1' })).rejects.toThrow(
      /Centralu .* did not start on Remote box \(it did not answer within 30 s\); it runs Centralu 0\.1\.0-beta\.115 again\. The end of its host\.log: host: the store was written by a newer Centralu/,
    )
    expect(runs.filter((k) => k !== 'open')).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'tail', 'stop', 'pointers', 'start'])
    await eventually(() => hub.links.list()[0]!.versions?.remote.version === MIN_SUPPORTED_VERSION && status(hub) === 'connected')
  })

  it('counts the Centralu the hub did not install as back once any host answers, not before', async () => {
    const { u, runs } = await setup({ startsVersion: '0.1.0-beta.150', busy: false, unmanaged: true })
    await expect(u.call('machines.update', { machineId: 'm1' })).rejects.toThrow(/did not start on Remote box \(it did not answer within 30 s\); it runs the Centralu that was there again\./)
    expect(runs.filter((k) => k !== 'open').slice(-3)).toEqual(['stop', 'pointers', 'start'])
  })
})

describe('machines.update waits for the sessions there to finish (#1399)', () => {
  const NODE = '24.21.0'
  const updatePayload = (cmd: string): { action?: string; activate?: boolean } | null => {
    const b64 = /^printf %s (\S+) \|/.exec(cmd)?.[1]
    const script = b64 ? Buffer.from(b64, 'base64').toString('utf8') : ''
    const arg = /"\$f" "([A-Za-z0-9+/=]+)"/.exec(script)?.[1]
    return arg ? (JSON.parse(Buffer.from(arg, 'base64').toString('utf8')) as { action?: string; activate?: boolean }) : null
  }
  const classifyUpdate = (cmd: string): string => {
    if (cmd.includes('serve --stop')) return 'stop'
    if (cmd.includes('serve --autostart')) return 'autostart'
    const b64 = /^printf %s (\S+) \|/.exec(cmd)?.[1]
    const script = b64 ? Buffer.from(b64, 'base64').toString('utf8') : ''
    if (script.includes('CENTRALU-PREFLIGHT')) return 'preflight'
    if (script.includes('say node ok')) return 'node'
    if (script.includes('host.log')) return 'tail'
    if (script.includes('CENTRALU-INSTALL uninstalled')) return 'uninstall'
    const p = updatePayload(cmd)
    return p?.action ?? (p?.activate === false ? 'install_beside' : 'install')
  }

  async function waiting(
    o: {
      noActivity?: boolean
      script?: (Partial<HostActivity> | 'fail')[]
      fails?: boolean
      deps?: Partial<MachineDeps>
      old?: string
      gate?: Promise<void>
      installGate?: Promise<void>
      protocol?: number
      installFails?: boolean
      credential?: true
    } = {},
  ) {
    const was = o.old ?? MIN_SUPPORTED_VERSION
    const secret = 'c'.repeat(43)
    const paired = o.credential ? { full: () => [{ id: 'cccc3333', label: 'hub:hub-mac-0123abcd', verifier: verifierOf(secret) }] } : {}
    const reg = await fakeRegistry(['centralu', '@centralu/host-linux-x64'].map((name) => ({ name, version: RELEASE, files: { 'package.json': '{}' } })))
    cleanups.push(() => reg.close())
    const activity: HostActivity = { working: 2, approvals: 1, questions: 0, background: 0, terminals: 1, commandRuns: 0 }
    let reads = 0
    let readsAtStop = -1
    let broken = !!o.fails
    let installBroken = !!o.installFails
    const asked = (): HostActivity => {
      const step = o.script?.[Math.min(reads++, o.script.length - 1)]
      if (broken || step === 'fail') throw new Error('the host could not count')
      return step ? { ...activity, working: 0, approvals: 0, questions: 0, background: 0, ...step } : activity
    }
    const resumes = memoryUpdateFolder()
    let running = await remoteHost(0, new Store(), { version: was, updateResume: resumes, ...paired, ...(o.noActivity ? {} : { activity: asked }) })
    let line = lineFor(running.port, { version: was, ...(o.credential ? { token: secret, credential: 'cccc3333' } : {}), ...(o.protocol !== undefined ? { protocolVersion: o.protocol } : {}) })
    const runs: string[] = []
    const stops: boolean[] = []
    const old = { version: was, node: NODE }
    const next = { version: RELEASE, node: NODE }
    const done = (x: unknown) => `CENTRALU-INSTALL done ${JSON.stringify(x)}\n`
    const switcher = fakeSwitcher({
      runs,
      stop: async () => {
        runs.push('stop')
        readsAtStop = reads
        stops.push(true)
        running.mgr.tenure.stopForUpdate()
        await running.close()
        line = { ...line, hostRunning: false }
      },
      start: () => startHost(),
      answers: () => true,
    })
    const exec = async (cmd: string) => {
      const switched = await switcher(cmd)
      if (switched) return switched
      const kind = classifyUpdate(cmd)
      runs.push(kind)
      const out = (stdout: string) => ({ code: 0, stderr: '', stdout })
      if (kind === 'autostart' && o.gate) await o.gate
      if (kind === 'install_beside') await o.installGate
      switch (kind) {
        case 'preflight':
          return out('CENTRALU-PREFLIGHT os=Linux arch=x86_64 glibc=2.39 musl=0 freeKb=99999999 tar=1 gzip=1 fetch=curl sha=sha256sum\n')
        case 'node':
          return out('CENTRALU-INSTALL node ok\n')
        case 'install_beside':
          if (installBroken) return { code: 1, stderr: 'npm error the registry did not answer', stdout: '' }
          return out(done({ installed: next, current: old, previous: null, removed: [], left: [] }))
        case 'autostart':
          return out('{"v":1,"autostart":{"ok":true,"on":false,"how":"systemd","linger":null}}\n')
        case 'uninstall':
          return out('CENTRALU-INSTALL uninstalled\n')
        case 'stop':
          stops.push(cmd.includes('CENTRALU_STOP_FOR=update'))
          await running.close()
          line = { ...line, hostRunning: false }
          return out('{"v":1,"stop":{"ok":true,"wasRunning":true,"how":"asked"}}\n')
        default:
          return out('')
      }
    }
    const startHost = async (): Promise<HostStart> => {
      runs.push('start')
      running = await remoteHost(0, running.store, { version: RELEASE, updateResume: resumes, ...(o.noActivity ? {} : { activity: asked }) })
      line = { ...lineFor(running.port, { version: RELEASE }), install: { managed: true, current: next, previous: old, node: NODE } }
      return { how: 'detached', note: null }
    }
    const tunnel = Object.assign(new DirectTunnel(() => line), { exec, startHost })
    const installer = { runtime: () => ({ node: { version: NODE, archives: { 'linux-x64': { file: `node-v${NODE}-linux-x64.tar.gz`, sha256: 'a'.repeat(64) } } } }), script: () => '// the installer', registry: { registry: reg.url } }
    const hub = await hubHost(() => line, new Store(), true, { tunnelFor: () => tunnel, installer, switchPollMs: 20, activityPollMs: 40, ...o.deps })
    const u = await ui(hub.port)
    await eventually(() => status(hub) === 'connected' || hub.links.list()[0]!.operation !== null || hub.links.list()[0]!.versions?.compatible === false)
    const idle = () => Object.assign(activity, { working: 0, approvals: 0, questions: 0, background: 0 })
    const stepsSeen = () =>
      u
        .events()
        .filter((e) => e.type === 'machine_status' && e.machine.operation)
        .map((e) => e.machine.operation.step as string)
    return {
      hub,
      u,
      runs,
      activity,
      idle,
      stepsSeen,
      stops,
      remote: () => running,
      ran: () => runs.filter((k) => k !== 'open'),
      readsAtStop: () => readsAtStop,
      breakReads: (on: boolean) => (broken = on),
      breakInstall: (on: boolean) => (installBroken = on),
      reads: () => reads,
    }
  }

  it('installs beside, then waits while sessions are in a turn, and stops the host only once none is', async () => {
    const { hub, u, ran, idle, stepsSeen } = await waiting()
    const call = u.call('machines.update', { machineId: 'm1' })
    await eventually(() => stepsSeen().includes('wait_idle'))
    await new Promise((r) => setTimeout(r, 400))
    expect(ran()).toEqual(['preflight', 'node', 'install_beside'])
    expect(hub.links.list()[0]!.operation?.step).toBe('wait_idle')
    idle()
    const r = await call
    expect(r).toMatchObject({ current: { version: RELEASE } })
    expect(r.note).toBeUndefined()
    expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
  })

  it('waits for a host too old to link, paired under a credential, reading it with its own connection under that credential (#2981)', async () => {
    const { u, ran, idle, stepsSeen } = await waiting({ credential: true, old: '0.1.0-beta.80' })
    const call = u.call('machines.update', { machineId: 'm1' })
    await eventually(() => stepsSeen().includes('wait_idle'))
    expect(ran()).not.toContain('stop')
    idle()
    await call
    expect(ran()).toContain('stop')
  })

  it('waits when no `when` is sent, as an older window means: it never stopped turns on purpose', async () => {
    const { u, ran, idle, stepsSeen } = await waiting()
    const call = u.call('machines.update', { machineId: 'm1' })
    await eventually(() => stepsSeen().includes('wait_idle'))
    expect(ran()).not.toContain('stop')
    idle()
    await call
    expect(ran()).toContain('stop')
  })

  it('updates at once when nothing is in a turn there, without a wait step', async () => {
    const { u, ran, idle, stepsSeen } = await waiting()
    idle()
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
    expect(stepsSeen()).not.toContain('wait_idle')
  })

  it('does not wait for terminals and running commands, which stay open for hours', async () => {
    const { u, ran, idle, activity } = await waiting()
    idle()
    Object.assign(activity, { terminals: 3, commandRuns: 2 })
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
  })

  it('can be cancelled while it waits: nothing is switched, the machine is not busy any more, and a later update goes through', async () => {
    const { hub, u, ran, idle, stepsSeen } = await waiting()
    const call = u.call('machines.update', { machineId: 'm1' })
    const failed = expect(call).rejects.toThrow(/was cancelled while it waited for the sessions there to finish; nothing was switched/)
    await eventually(() => stepsSeen().includes('wait_idle'))
    expect(hub.links.installRefusal('m1', 'rollback')).toBe('Remote box is busy with update; wait until it is done')
    await u.call('machines.cancelUpdate', { machineId: 'm1' })
    await failed
    expect(ran()).toEqual(['preflight', 'node', 'install_beside'])
    expect(hub.links.list()[0]!.operation).toBeNull()
    await eventually(() => status(hub) === 'connected')
    idle()
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
  })

  it('stops the turns at once when the person chose it, says how many it ended, and has the next host continue them (#1618)', async () => {
    const { u, ran, stepsSeen, stops } = await waiting()
    const r = await u.call('machines.update', { machineId: 'm1', when: 'now' })
    expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
    expect(stepsSeen()).not.toContain('wait_idle')
    expect(r.note).toMatch(/Updating stopped Centralu on Remote box with 3 sessions in a turn; Centralu continues each of those turns on the new version, and 1 open terminal or project command there closed/)
    expect(stops).toEqual([true])
  })

  describe.each([
    ['rollback', 'Rolling back stopped Centralu on Remote box with 2 sessions in a turn; Centralu continues each of those turns on the older version'],
    ['uninstall', 'Uninstalling stopped Centralu on Remote box with 2 sessions in a turn; those turns were lost'],
  ] as const)('a %s (#3470)', (kind, stopped) => {
    async function busyAgain() {
      const logs: string[] = []
      const w = await waiting({ deps: { log: (l) => logs.push(l) } })
      w.idle()
      await w.u.call('machines.update', { machineId: 'm1' })
      await eventually(() => status(w.hub) === 'connected')
      Object.assign(w.activity, { working: 2 })
      const before = w.ran().length
      const operation = () => w.hub.links.list()[0]!.operation
      return { ...w, logs, operation, since: () => w.ran().slice(before), call: (when?: 'idle' | 'now') => w.u.call(`machines.${kind}`, { machineId: 'm1', ...(when ? { when } : {}) }) }
    }

    it('waits for the sessions in a turn as an update does, stops nothing when it is cancelled, and goes on once none is', async () => {
      const { u, call, idle, operation, since } = await busyAgain()
      const cancelled = expect(call()).rejects.toThrow(`The ${kind} of Remote box was cancelled while it waited for the sessions there to finish; nothing was switched`)
      await eventually(() => operation()?.step === 'wait_idle')
      expect(operation()).toMatchObject({ kind, count: 2 })
      await u.call('machines.cancelUpdate', { machineId: 'm1' })
      await cancelled
      expect(since()).toEqual([])
      const second = call()
      await eventually(() => operation()?.step === 'wait_idle')
      idle()
      await second
      expect(since()).toContain('stop')
    })

    it('shows from its start that it is underway, asks a host that hangs for 5 seconds at most, and can be cancelled while it cannot be read', async () => {
      const { u, call, operation, since, breakReads, stepsSeen } = await busyAgain()
      const steps = stepsSeen().length
      const asked = vi.spyOn(RemoteClient.prototype, 'call')
      cleanups.push(() => asked.mockRestore())
      breakReads(true)
      const cancelled = expect(call()).rejects.toThrow('was cancelled while it waited')
      await eventually(() => operation()?.step === 'wait_unread')
      await u.call('machines.cancelUpdate', { machineId: 'm1' })
      await cancelled
      expect(stepsSeen().slice(steps)).toEqual(['preflight', 'wait_unread'])
      expect(asked).toHaveBeenCalledWith('host.activity', {}, 5_000)
      expect(since()).toEqual([])
    })

    it('stops the turns at once when the person chose it, and says what becomes of them', async () => {
      const { call, since, logs } = await busyAgain()
      const r = await call('now')
      expect(since()).toContain('stop')
      expect(logs.join('\n')).toContain(stopped)
      if (kind === 'rollback') expect(r.note).toContain(stopped)
    })
  })

  it('a forced update of a machine with nothing in a turn says nothing was stopped', async () => {
    const { u, idle } = await waiting()
    idle()
    expect((await u.call('machines.update', { machineId: 'm1', when: 'now' })).note).toBeUndefined()
  })

  it('reads what runs once more right before it stops the host, and keeps waiting when a turn began meanwhile', async () => {
    const { u, ran, readsAtStop } = await waiting({ script: [{}, { working: 1 }, {}, {}] })
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
    expect(readsAtStop()).toBeGreaterThanOrEqual(4)
  })

  it('keeps waiting through failed readings once a turn has been seen, and stops only on a reading of none', async () => {
    const { u, ran, idle, stepsSeen, breakReads } = await waiting()
    const call = u.call('machines.update', { machineId: 'm1' })
    await eventually(() => stepsSeen().includes('wait_idle'))
    breakReads(true)
    await eventually(() => stepsSeen().includes('wait_unread'))
    await new Promise((r) => setTimeout(r, 500))
    expect(ran()).toEqual(['preflight', 'node', 'install_beside'])
    breakReads(false)
    idle()
    await call
    expect(ran()).toContain('stop')
    expect(stepsSeen()).toContain('wait_idle')
  })

  it('does not stop on a failed reading right before the stop, but reads again', async () => {
    const { u, ran, readsAtStop } = await waiting({ script: [{}, 'fail', {}, {}] })
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
    expect(readsAtStop()).toBeGreaterThanOrEqual(4)
  })

  it('does not wait for a host whose answer fails, once it has read it again twice', async () => {
    const { u, ran, stepsSeen } = await waiting({ fails: true })
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
    expect(stepsSeen()).not.toContain('wait_idle')
  })

  it('ends the wait when the machine is removed meanwhile, saying so, and nothing was switched', async () => {
    const { u, ran, stepsSeen } = await waiting()
    const call = u.call('machines.update', { machineId: 'm1' })
    const failed = expect(call).rejects.toThrow(/ended while it waited for the sessions there to finish, since the machine was removed or the hub stopped; nothing was switched/)
    await eventually(() => stepsSeen().includes('wait_idle'))
    await u.call('machines.remove', { machineId: 'm1' })
    await failed
    expect(ran()).not.toContain('stop')
  })

  it('says so when no update waits to be cancelled', async () => {
    const { u } = await waiting()
    await expect(u.call('machines.cancelUpdate', { machineId: 'm1' })).rejects.toThrow(/Nothing is waiting for the sessions on Remote box to finish/)
  })

  it('does not wait for a host that cannot say what runs (from before host.activity), as before', async () => {
    const { u, ran, stepsSeen } = await waiting({ noActivity: true })
    await u.call('machines.update', { machineId: 'm1' })
    expect(ran()).toContain('stop')
    expect(stepsSeen()).not.toContain('wait_idle')
  })

  describe("follows the hub's version while automatic updates are on (#1508)", () => {
    const auto = (on = true) => {
      const state = { on }
      return { state, deps: { autoUpdate: () => state.on, followRetryMs: 150 } satisfies Partial<MachineDeps>, old: OLDER }
    }
    const OLDER = MIN_SUPPORTED_VERSION

    it('starts an update by itself once it finds the machine older, stops the turns and terminals there at once, and has the next host continue the turns', async () => {
      const a = auto()
      const logs: string[] = []
      const { hub, ran, stepsSeen, activity, stops } = await waiting({ deps: { ...a.deps, log: (l: string) => logs.push(l) }, old: a.old })
      expect(activity).toMatchObject({ working: 2, approvals: 1, terminals: 1 })
      await eventually(() => ran().includes('prune'))
      expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
      expect(stepsSeen()).not.toContain('wait_idle')
      expect(stepsSeen()).not.toContain('wait_open')
      expect(stops).toEqual([true])
      expect(logs.join('\n')).toMatch(/Updating stopped Centralu on Remote box with 3 sessions in a turn; Centralu continues each of those turns on the new version, and 1 open terminal or project command there closed/)
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE && status(hub) === 'connected')
      expect(hub.links.followsHub('m1')).toBe(false)
      expect(hub.links.list()[0]!.followHub ?? null).toBeNull()
      hub.links.reconnect('m1')
      await eventually(() => status(hub) === 'connected')
      await new Promise((r) => setTimeout(r, 200))
      expect(ran().filter((k) => k === 'install_beside')).toHaveLength(1)
    })

    it.each([
      { hub: '1.0.0', computer: RELEASE, follows: true },
      { hub: '1.1.0-beta.1', computer: '1.0.0', follows: true },
      { hub: '1.0.0', computer: '1.1.0-beta.1', follows: false },
      { hub: RELEASE, computer: '1.0.0', follows: false },
    ])('a computer on $computer follows a hub on $hub: $follows, by plain version order (#3337)', async ({ hub: version, computer, follows }) => {
      let on = false
      const remote = await remoteHost(0, new Store(), { version: computer })
      const line = lineFor(remote.port, { version: computer })
      const tunnel = Object.assign(new DirectTunnel(() => line), { exec: async () => ({ code: 0, stdout: '', stderr: '' }) })
      const installer = { runtime: () => ({ node: { version: NODE, archives: {} } }), script: () => '' }
      const hub = await hubHost(() => line, new Store(), true, { hub: { version, protocolVersion: PROTOCOL_VERSION, dev: false }, tunnelFor: () => tunnel, installer, autoUpdate: () => on })
      await eventually(() => status(hub) === 'connected')
      on = true
      expect(hub.links.followsHub('m1')).toBe(follows)
      expect(hub.links.list()[0]!.versions?.older).toBe(follows ? 'remote' : 'hub')
    })

    it('starts nothing while automatic updates are off, and an update then needs the person', async () => {
      const a = auto(false)
      const { hub, ran } = await waiting({ deps: a.deps, old: a.old })
      await new Promise((r) => setTimeout(r, 300))
      expect(ran()).toEqual([])
      expect(hub.links.followsHub('m1')).toBe(false)
    })

    it('updates by itself a machine below the minimum supported version, whose link is held until then (#1143)', async () => {
      const a = auto()
      const { hub, ran } = await waiting({ deps: a.deps, old: '0.1.0-beta.44' })
      await eventually(() => ran().includes('prune'))
      expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE && status(hub) === 'connected')
    })

    it('holds a machine just below the minimum while automatic updates are off, and an update the person asks for connects it (#3326)', async () => {
      const a = auto(false)
      let install = () => {}
      const { hub, u, ran } = await waiting({ deps: a.deps, old: '0.1.0-beta.114', installGate: new Promise((r) => (install = r)) })
      await eventually(() => status(hub) === 'versions_differ')
      expect(hub.links.list()[0]!.versions).toMatchObject({ older: 'remote', compatible: false })
      expect(ran()).toEqual([])
      await expect(u.call('agents.interrupt', { sessionId: 'm1.w1' })).rejects.toThrow('Remote box runs Centralu 0.1.0-beta.114, too old for this computer; ask the person to update it (Settings, Machines), then try again')
      const update = u.call('machines.update', { machineId: 'm1', when: 'now' })
      await eventually(() => ran().includes('install_beside'))
      await expect(u.call('agents.interrupt', { sessionId: 'm1.w1' })).rejects.toThrow('Remote box is not reachable right now; the update there is under way; this works again once its link is back')
      install()
      await update
      expect(u.events().filter((e) => e.type === 'machine_status' && JSON.stringify(e.machine.reach).includes('attempt'))).toEqual([])
      expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE && status(hub) === 'connected')
    })

    it('starts when automatic updates go on, for a machine already connected', async () => {
      const a = auto(false)
      const { hub, ran, idle, activity } = await waiting({ deps: a.deps, old: a.old })
      idle()
      Object.assign(activity, { terminals: 0, commandRuns: 0 })
      a.state.on = true
      hub.links.followHub()
      await eventually(() => ran().includes('prune'))
    })

    it('updates by itself, over SSH and with nothing read, a machine on another protocol whose link is held', async () => {
      const a = auto()
      const { hub, ran, reads } = await waiting({ deps: a.deps, old: a.old, protocol: PROTOCOL_VERSION - 1 })
      await eventually(() => ran().includes('prune'))
      expect(ran()).toEqual(['preflight', 'node', 'install_beside', 'stop', 'pointers', 'start', 'prune'])
      expect(reads()).toBe(0)
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE && status(hub) === 'connected')
    })

    it('updates by itself a machine that cannot say what runs there', async () => {
      const a = auto()
      const { hub, ran } = await waiting({ noActivity: true, deps: a.deps, old: a.old })
      await eventually(() => ran().includes('prune'))
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE)
    })

    it('tries a failed update once more later, then leaves it to the person', async () => {
      const a = auto()
      const { hub, ran } = await waiting({ installFails: true, deps: a.deps, old: a.old })
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt != null)
      expect(hub.links.list()[0]!.followHub?.failed).toMatch(/registry did not answer/)
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt === null)
      await new Promise((r) => setTimeout(r, 400))
      expect(ran().filter((k) => k === 'install_beside')).toHaveLength(2)
      expect(ran()).not.toContain('stop')
      expect(hub.links.followsHub('m1')).toBe(false)
    })

    it('has the host there list the turn it ends as it stops, one the hub never read included, and the next host continue it', async () => {
      const a = auto(false)
      const { hub, ran, remote } = await waiting({ deps: a.deps, old: a.old })
      const project = await trustedProject(remote().mgr, folder())
      const s = await remote().mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
      await remote().mgr.inputs.send(s.id, 'a question for you')
      await eventually(() => remote().mgr.table.listSessions().find((x) => x.id === s.id)?.state === 'waiting_approval')
      a.state.on = true
      hub.links.followHub()
      await eventually(() => ran().includes('prune'))
      await eventually(() => remote().mgr.tenure.updateContinued().some((c) => c.sessionId === s.id))
      expect(remote().mgr.table.listSessions().find((x) => x.id === s.id)?.state).not.toBe('idle')
    })

    it('starts nothing at a reconnect while its retry waits for its time', async () => {
      const a = auto()
      const { hub, ran } = await waiting({ deps: { ...a.deps, followRetryMs: 60_000 }, old: a.old, installFails: true })
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt != null)
      expect(ran().filter((k) => k === 'install_beside')).toHaveLength(1)
      hub.links.reconnect('m1')
      await eventually(() => status(hub) === 'connected')
      await new Promise((r) => setTimeout(r, 300))
      expect(ran().filter((k) => k === 'install_beside')).toHaveLength(1)
    })

    it('runs a retry that came due while another operation held the machine, once that one ends', async () => {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      const a = auto()
      const { hub } = await waiting({ installFails: true, deps: { ...a.deps, followRetryMs: 100 }, old: a.old, gate })
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt != null)
      const autostart = hub.links.autostart('m1', true).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 300))
      expect(hub.links.list()[0]!.followHub?.retryAt).not.toBeNull()
      release()
      await autostart
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt === null)
    })

    it("runs a limited caller's unasked update as the hub's own: at once, also where what runs there cannot be read", async () => {
      const a = auto(false)
      const { hub, ran } = await waiting({ noActivity: true, deps: a.deps, old: a.old })
      a.state.on = true
      const rpc = createRpcHandler(hub.mgr, new Map(), { machines: hub.links })
      await rpc('machines.update', { machineId: 'm1' }, { client: 1, rights: 'limited', covered: true })
      expect(ran()).toContain('stop')
    })

    it("runs a retry that came due while the person's update ran, and drops the failure once the machine is on the hub's version", async () => {
      const a = auto()
      a.deps.followRetryMs = 100
      const { hub, u, ran, breakInstall } = await waiting({ deps: a.deps, old: a.old, installFails: true })
      await eventually(() => hub.links.list()[0]!.followHub?.retryAt != null)
      breakInstall(false)
      const mine = u.call('machines.update', { machineId: 'm1', when: 'now' })
      await new Promise((r) => setTimeout(r, 250))
      await mine
      await eventually(() => hub.links.list()[0]!.versions?.remote.version === RELEASE)
      expect(hub.links.list()[0]!.followHub ?? null).toBeNull()
      expect(ran().filter((k) => k === 'install_beside')).toHaveLength(2)
    })
  })
})
