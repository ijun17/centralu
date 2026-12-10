import { afterAll, afterEach, beforeAll, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRegistry, fakeServe, linuxRemote, type FakePackage, type FakeRegistry } from '../links/fake-registry.test-helpers.js'
import { installRemote, installScript, type RemoteRuntime } from './install.js'
import { SshTunnel } from '../links/tunnel.js'
import { updateRemote, type HostControl, type UpdateStep } from './update.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * Update, rollback and uninstall (plan §10.5, phase 3 step 4) against the installer's harness: a fake
 * `ssh` hands each command to this machine's `sh` under a fake HOME, packages and Node come from a
 * fake registry, and the scripts and `remote-install.mjs` run for real. Each fake `centralu.mjs`
 * plays its version's `serve`: `--stop` and `--detach` write what happened to `<data>/events` and
 * which version runs to `<data>/running`; `FAKE_BROKEN=<version>` makes that version fail to start
 * and leave a line in `host.log`. `--autostart off` removes `<data>/autostart`, the stand-in for a boot
 * entry; `FAKE_AUTOSTART_FAILS` makes it refuse, `FAKE_NO_AUTOSTART` plays a version that predates it.
 */

export const SERVE_MJS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve.mjs')
export const NODE_V = '24.21.0'

/** The harness above for one describe block: its hooks registered there, and what its tests use */
export function updateOverFakeSsh() {
  let root: string
  let home: string
  let reg: FakeRegistry
  let runtime: RemoteRuntime
  let machine: ReturnType<typeof linuxRemote>

  const pkgs = (version: string): FakePackage[] => [
    {
      name: 'centralu',
      version,
      files: {
        'package.json': JSON.stringify({ name: 'centralu', version }),
        'bin/centralu.mjs': fakeServe(version, { realServe: pathToFileURL(SERVE_MJS).href }),
        'bin/serve.mjs': `export { managedLauncherScript } from ${JSON.stringify(pathToFileURL(SERVE_MJS).href)}\n`,
        // How the hub tells a version that runs its own switch (update.ts `switchCommand`); its --switch is the real launcher's
        'bin/serve-switch.mjs': '// the fake centralu.mjs runs the real launcher\'s serve --switch\n',
      },
    },
    { name: '@centralu/linux-x64', version, files: { 'package.json': '{}', 'host/main.mjs': 'export {}\n' } },
  ]

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-update-'))
    home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    machine = linuxRemote(root, NODE_V)
    reg = await fakeRegistry([...pkgs('9.9.1'), ...pkgs('9.9.2'), ...pkgs('9.9.3')])
    reg.addNodeArchive(machine.archive)
    runtime = machine.runtime
  })
  afterAll(async () => {
    await reg.close()
    rmSync(root, { recursive: true, force: true })
  })
  /*
   * The commands a test sent the machine and did not wait for (a hub that is gone, an update left running) end before its
   * data folder goes. One that outlived it acted in the next test's folder: a handover that had not yet read its switch
   * there waited its 10 s for it, then ran the switch itself, stopping the next test's host
   */
  const sent = new Set<Promise<unknown>>()
  afterEach(async () => {
    await Promise.allSettled(sent)
    rmSync(join(home, '.centralu'), { recursive: true, force: true })
  })

  const data = (...p: string[]) => join(home, '.centralu', ...p)
  const remote = (...p: string[]) => data('remote', ...p)
  const events = () => (existsSync(data('events')) ? readFileSync(data('events'), 'utf8').trim().split('\n') : [])
  const running = () => (existsSync(data('running')) ? readFileSync(data('running'), 'utf8') : null)
  /** How often `serve --connection` was asked through `version` (the fake's `connections` file) */
  const asked = (version: string) => (existsSync(data('connections')) ? readFileSync(data('connections'), 'utf8').split('\n').filter((v) => v === version).length : 0)

  /** A HostControl as LinkedMachine gives one, with this machine as the remote; what it saw is kept */
  const control = (env: Record<string, string> = {}, o: { exec?: HostControl['exec']; followMs?: number } = {}) => {
    const t = new SshTunnel({ target: 'box', ssh: machine.ssh, env: machine.env(env) })
    /** A command over the link, waited for by `afterEach` whether or not the test waits for it */
    const send: HostControl['exec'] = (cmd) => {
      const r = t.exec(cmd)
      sent.add(r)
      const settled = () => void sent.delete(r)
      r.then(settled, settled)
      return r
    }
    const seen: string[] = []
    const c: HostControl = {
      exec: o.exec ?? send,
      spec: { shell: 'posix' },
      target: 'box',
      script: installScript(),
      hold: () => void seen.push('hold'),
      step: (s: UpdateStep) => void (seen.at(-1) !== s && seen.push(s)),
      pollMs: 100,
      ...(o.followMs ? { followMs: o.followMs } : {}),
    }
    return { c, seen, t, send }
  }
  /** What the fake versions are told (`FAKE_*`), in the data folder as well as the session's environment */
  const tell = (env: Record<string, string>) => {
    mkdirSync(data(), { recursive: true })
    writeFileSync(data('fake-env.json'), JSON.stringify(env))
  }
  const update = (version: string, env: Record<string, string> = {}, o: { exec?: HostControl['exec']; followMs?: number } = {}) => {
    tell(env)
    const { c, seen } = control(env, o)
    return { seen, done: updateRemote(c, { version, runtime, registry: { registry: reg.url }, nodeDist: `${reg.url}/dist` }) }
  }
  /** `serve --detach` through the link's lookup, as a reconnecting hub runs it */
  const startThere = async () => {
    const how = await control().t.startHost()
    expect(how.how).toBe('detached')
  }
  /** 9.9.1 installed by the hub and running, as after an earlier install and a link that started it */
  const installedAndRunning = async () => {
    const { c } = control()
    await installRemote({ exec: c.exec, spec: c.spec, target: 'box', version: '9.9.1', runtime, script: c.script, registry: { registry: reg.url }, nodeDist: `${reg.url}/dist` })
    await startThere()
    expect(running()).toBe('9.9.1')
    rmSync(data('events'))
  }
  const switchNow = () => JSON.parse(readFileSync(remote('switch.json'), 'utf8')) as { id: string; pid: number; step: string; outcome?: string; interrupted?: boolean; seen?: boolean }
  /** A hub that asks nothing more once it handed the switch over: gone, as one that died or lost its link for good */
  const goneAfterHandover = (): HostControl['exec'] => {
    const { send } = control()
    let gone = false
    return async (cmd) => {
      if (gone) return new Promise<never>(() => {})
      const r = await send(cmd)
      gone = r.stdout.includes('"switch":{')
      return r
    }
  }
  /** Ends the switcher held at `step` (its pid in switch.json, a process this test's fakes started), then what it held */
  const killSwitcher = async (step: string) => {
    await eventually(() => existsSync(data('holding')), 30_000)
    expect(switchNow().step).toBe(step)
    const pid = switchNow().pid
    process.kill(pid, 'SIGKILL')
    await eventually(() => {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        return true
      }
    })
    // What it held outlives it, and ends having done nothing once it has read this: read by none, the word would be left
    // for whatever a later test holds in this same folder
    writeFileSync(data('release'), 'quit')
    await eventually(() => !existsSync(data('release')))
  }

  return {
    data, remote, events, running, asked, control, tell, update, startThere, installedAndRunning, switchNow, goneAfterHandover, killSwitcher,
    /** The fake registry, once the hooks made it */
    registry: () => reg,
  }
}
