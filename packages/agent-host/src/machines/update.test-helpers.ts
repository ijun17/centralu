import { spawnSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRegistry, fakeServe, linuxRemote, type FakePackage, type FakeRegistry } from '../links/fake-registry.test-helpers.js'
import { installRemote, installScript, type RemoteRuntime } from './install.js'
import { SshTunnel } from '../links/tunnel.js'
import { updateRemote, type HostControl, type UpdateStep } from './update.js'
import { eventually } from '../../../../tooling/test-timing.js'

export const SERVE_MJS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve.mjs')
export const NODE_V = '24.21.0'

export const handOverAnswered = (stdout: string): boolean => stdout.includes('"switch":{')

function startedBelow(pid: number): string[] {
  const rows = String(spawnSync('ps', ['-Ao', 'pid=,ppid=,stat=,etime=,args=']).stdout).split('\n').map((row) => row.trim().slice(0, 200))
  const below = (parent: string): string[] => rows.filter((row) => row.split(/\s+/)[1] === parent).flatMap((row) => [row, ...below(row.split(/\s+/)[0]!)])
  return below(String(pid))
}

export function updateOverFakeSsh() {
  let root: string
  let home: string
  let reg: FakeRegistry
  let runtime: RemoteRuntime
  let machine: ReturnType<typeof linuxRemote>
  let unanswered: Map<Promise<unknown>, string>

  const pkgs = (version: string): FakePackage[] => [
    {
      name: 'centralu',
      version,
      files: {
        'package.json': JSON.stringify({ name: 'centralu', version }),
        'bin/centralu.mjs': fakeServe(version, { realServe: pathToFileURL(SERVE_MJS).href }),
        'bin/serve.mjs': `export { managedLauncherScript } from ${JSON.stringify(pathToFileURL(SERVE_MJS).href)}\n`,
        'bin/serve-switch.mjs': '// the fake centralu.mjs runs the real launcher\'s serve --switch\n',
      },
    },
    { name: '@centralu/host-linux-x64', version, files: { 'package.json': '{}', 'host/main.mjs': 'export {}\n' } },
  ]

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-update-'))
    machine = linuxRemote(root, NODE_V)
    reg = await fakeRegistry([...pkgs('9.9.1'), ...pkgs('9.9.2'), ...pkgs('9.9.3')])
    reg.addNodeArchive(machine.archive)
    runtime = machine.runtime
  })
  afterAll(async () => {
    await reg.close()
    rmSync(root, { recursive: true, force: true })
  })
  beforeEach(() => {
    home = mkdtempSync(join(root, 'home-'))
    unanswered = new Map()
  })
  const whereItHangs = () => [...unanswered.values(), `last asked of the registry: ${reg.hits.at(-1)}`, ...startedBelow(process.pid)]
  afterEach(() => eventually(() => unanswered.size === 0, 9_000).catch(() => expect(whereItHangs()).toEqual([])))

  const data = (...p: string[]) => join(home, '.centralu', ...p)
  const remote = (...p: string[]) => data('remote', ...p)
  const events = () => (existsSync(data('events')) ? readFileSync(data('events'), 'utf8').trim().split('\n') : [])
  const running = () => (existsSync(data('running')) ? readFileSync(data('running'), 'utf8') : null)
  const asked = (version: string) => (existsSync(data('connections')) ? readFileSync(data('connections'), 'utf8').split('\n').filter((v) => v === version).length : 0)

  type Overrides = Pick<Partial<HostControl>, 'exec' | 'followMs' | 'beforeStop'>
  const control = (env: Record<string, string> = {}, o: Overrides = {}) => {
    const t = new SshTunnel({ target: 'box', ssh: machine.ssh, env: machine.env({ HOME: home, ...env }) })
    const send: HostControl['exec'] = (cmd) => {
      const r = t.exec(cmd)
      const open = unanswered.set(r, JSON.stringify(cmd).replace(/\S{200,}/g, '…'))
      const settled = () => void open.delete(r)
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
      ...(o.beforeStop ? { beforeStop: o.beforeStop } : {}),
    }
    return { c, seen, t, send }
  }
  const tell = (env: Record<string, string>) => {
    mkdirSync(data(), { recursive: true })
    writeFileSync(data('fake-env.json'), JSON.stringify(env))
  }
  const update = (version: string, env: Record<string, string> = {}, o: Overrides = {}) => {
    tell(env)
    const { c, seen } = control(env, o)
    return { seen, done: updateRemote(c, { version, runtime, registry: { registry: reg.url }, nodeDist: `${reg.url}/dist` }) }
  }
  const startThere = async () => {
    const how = await control().t.startHost()
    expect(how.how).toBe('detached')
  }
  const installedAndRunning = async () => {
    const { c } = control()
    await installRemote({ exec: c.exec, spec: c.spec, target: 'box', version: '9.9.1', runtime, script: c.script, registry: { registry: reg.url }, nodeDist: `${reg.url}/dist` })
    await startThere()
    expect(running()).toBe('9.9.1')
    rmSync(data('events'))
  }
  const switchNow = () => JSON.parse(readFileSync(remote('switch.json'), 'utf8')) as { id: string; pid: number; step: string; outcome?: string; interrupted?: boolean; seen?: boolean }
  const goneAfterHandover = (): HostControl['exec'] => {
    const { send } = control()
    let gone = false
    return async (cmd) => {
      if (gone) return new Promise<never>(() => {})
      const r = await send(cmd)
      gone = handOverAnswered(r.stdout)
      return r
    }
  }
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
    writeFileSync(data('release'), 'quit')
    await eventually(() => !existsSync(data('release')))
  }

  return {
    data, remote, events, running, asked, control, tell, update, startThere, installedAndRunning, switchNow, goneAfterHandover, killSwitcher,
    registry: () => reg,
  }
}
