import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRegistry, fakeServe, hungHolderAlive, hungListening, linuxRemote, type FakePackage, type FakeRegistry } from '../links/fake-registry.test-helpers.js'
import { installRemote, installScript, type RemoteRuntime } from './install.js'
import { SshTunnel, SwitchUnderWay } from '../links/tunnel.js'
import { parseStopLine, readSwitchStatus, rollbackRemote, stopRemoteHost, uninstallRemote, updateRemote, type HostControl, type UpdateStep } from './update.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'

/**
 * Update, rollback and uninstall (plan §10.5, phase 3 step 4) against the installer's harness: a fake
 * `ssh` hands each command to this machine's `sh` under a fake HOME, packages and Node come from a
 * fake registry, and the scripts and `remote-install.mjs` run for real. Each fake `centralu.mjs`
 * plays its version's `serve`: `--stop` and `--detach` write what happened to `<data>/events` and
 * which version runs to `<data>/running`; `FAKE_BROKEN=<version>` makes that version fail to start
 * and leave a line in `host.log`. `--autostart off` removes `<data>/autostart`, the stand-in for a boot
 * entry; `FAKE_AUTOSTART_FAILS` makes it refuse, `FAKE_NO_AUTOSTART` plays a version that predates it.
 */

const SERVE_MJS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve.mjs')
const NODE_V = '24.21.0'

describe('parseStopLine', () => {
  it('reads serve --stop’s line under anything else it printed, and nothing else', () => {
    expect(parseStopLine('motd\n{"v":1,"stop":{"ok":true,"wasRunning":true,"how":"asked"}}\n')).toEqual({ ok: true, wasRunning: true, message: null })
    expect(parseStopLine('{"v":1,"stop":{"ok":false,"wasRunning":true,"message":"still running"}}')).toEqual({ ok: false, wasRunning: true, message: 'still running' })
    expect(parseStopLine('{"v":1,"port":1}\nCENTRALU-NOT-FOUND\n')).toBeNull()
  })
})

describe('stopRemoteHost', () => {
  it('says what the serve there printed when it gave no stop line', async () => {
    const stop = stopRemoteHost({ exec: async () => ({ code: 2, stderr: 'unknown option for serve: --stop', stdout: '' }), spec: { shell: 'posix' }, target: 'box' }, { forUpdate: true })
    await expect(stop).rejects.toThrow('Stopping Centralu on box gave no answer: unknown option for serve: --stop')
  })
})

// A Linux remote played by this machine's sh (`linuxRemote`); the Windows counterpart is install-windows.test.ts.
describe.skipIf(process.platform === 'win32')('update, rollback and uninstall over a fake ssh into a real sh (plan §10.5)', () => {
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

  it('installs beside, hands the switch to the machine, which stops the old host, switches, starts and checks the new one, then prunes', async () => {
    await installedAndRunning()
    const { seen, done } = update('9.9.2')
    const r = await done
    expect(r).toMatchObject({ current: { version: '9.9.2', node: NODE_V }, previous: { version: '9.9.1', node: NODE_V } })
    // The old version stopped itself (its own serve), then the new one started: the stop ran before the switch
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
    expect(running()).toBe('9.9.2')
    expect(seen.slice(0, 6)).toEqual(['preflight', 'registry', 'node', 'centralu', 'hold', 'stop'])
    expect(seen.at(-1)).toBe('prune')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.2 ${NODE_V}\n`)
    expect(readFileSync(remote('previous'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    // A third version removes the first only once it answered
    expect(await update('9.9.3').done).toMatchObject({ current: { version: '9.9.3' }, previous: { version: '9.9.2' }, removed: ['9.9.1'] })
    expect(readdirSync(remote('versions')).sort()).toEqual(['9.9.2', '9.9.3'])
  }, 90_000 * SLOW)

  it('touches nothing that runs when the old host will not stop: the new version waits beside', async () => {
    await installedAndRunning()
    await expect(update('9.9.2', { FAKE_STOP_FAILS: '1' }).done).rejects.toThrow(/Centralu on box could not be stopped: the host on 127\.0\.0\.1:4141 is still running/)
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(existsSync(remote('previous'))).toBe(false)
    expect(existsSync(remote('versions', '9.9.2', 'install.json'))).toBe(true)
    expect(events()).toEqual(['stop 9.9.1 (for update)'])
  }, 60_000 * SLOW)

  it('puts the old version back and starts it when the new one does not answer, with the end of its log', async () => {
    await installedAndRunning()
    const { seen, done } = update('9.9.2', { FAKE_BROKEN: '9.9.2' })
    await expect(done).rejects.toThrow(
      /Centralu 9\.9\.2 did not start on box \(the host exited before it answered\); it runs Centralu 9\.9\.1 again\. The end of its host\.log: host 9\.9\.2: the store was written by a newer Centralu/,
    )
    expect(seen).toContain('roll_back')
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2', 'stop - (for update)', 'start 9.9.1'])
    expect(running()).toBe('9.9.1')
    // The pointers are what they were, and nothing was removed: both versions are still there
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(existsSync(remote('previous'))).toBe(false)
    expect(readdirSync(remote('versions')).sort()).toEqual(['9.9.1', '9.9.2'])
  }, 60_000 * SLOW)

  /*
   * #1903: the new version's host took host.lock and hung before it listened. The put-back's stop found nothing on the
   * port and signalled nothing, and the old version then failed on the lock: no host at all
   */
  it('ends a new version that took the lock and hung, by the pid its lock names, and the old one runs again', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_HANGS: '9.9.2' })
    const hung = () => Number(readFileSync(data('hung'), 'utf8'))
    try {
      await expect(done).rejects.toThrow(/Centralu 9\.9\.2 did not start on box \(the host did not answer within 30 s\); it runs Centralu 9\.9\.1 again\./)
      // A live host holds the folder: it may still answer, so the switch asked it again and again before it gave up (#2697)
      expect(asked('9.9.2')).toBeGreaterThanOrEqual(3)
      expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2', 'stop hung (for update)', 'start 9.9.1'])
      expect(running()).toBe('9.9.1')
      expect(await hungListening(data())).toBe(false)
    } finally {
      // Only the process this test's fake started: the one its lock still names, listening or not (a pid alone may be another's by now)
      if (existsSync(data('hung')) && (await hungHolderAlive(data()))) {
        try {
          process.kill(hung(), 'SIGKILL')
        } catch {
          // already gone
        }
      }
    }
  }, 90_000 * SLOW)

  /*
   * #2356 item 1: a new version that copies a large store before its first step took longer than the check. The switch put
   * the old version back, its stop ended the copy, and every later try copied the whole store again
   */
  it('waits for a new version that copies its store for longer than the check, and keeps it (#2334)', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_COPIES: '9.9.2', FAKE_COPY_MS: '35000' })
    try {
      expect(await done).toMatchObject({ current: { version: '9.9.2', node: NODE_V }, previous: { version: '9.9.1', node: NODE_V } })
      expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
      expect(running()).toBe('9.9.2')
    } finally {
      // Only the process this test's fake started, while its lock still names it
      if (existsSync(data('hung')) && (await hungHolderAlive(data()))) {
        try {
          process.kill(Number(readFileSync(data('hung'), 'utf8')), 'SIGKILL')
        } catch {
          // already gone
        }
      }
    }
  }, 120_000 * SLOW)

  it('does not say the old version runs again before it said hello, and says the stop before it failed', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_BROKEN: '9.9.2', FAKE_STOP_FAILS: '-', FAKE_SILENT: '9.9.1' })
    await expect(done).rejects.toThrow(
      /Centralu 9\.9\.2 did not start on box \(the host exited before it answered\), and putting back Centralu 9\.9\.1 failed too: it did not answer within 30 s either \(after Centralu on box could not be stopped: the host on 127\.0\.0\.1:4141 is still running\)\./,
    )
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  // #1903: the link dropped between the stop and the start; every command after the stop fails, and the machine ends on the new version
  it('ends on the new version when the link drops once the old host stopped, with no command from the hub after it', async () => {
    await installedAndRunning()
    let down = false
    const { send } = control()
    const exec: HostControl['exec'] = async (cmd) => {
      if (down) throw new Error('ssh: connect to host box port 22: Connection timed out')
      return send(cmd)
    }
    // The switcher waits once the old host stopped, so the link drops after the stop and before any outcome: dropped on the
    // first command answered after the stop instead, a loaded runner's switcher could finish between two reads (#2500)
    const { done } = update('9.9.2', { FAKE_HOLD: 'stopped' }, { exec, followMs: 3_000 })
    await eventually(() => existsSync(data('holding')), 60_000)
    down = true
    writeFileSync(data('release'), 'go')
    await expect(done).rejects.toThrow(/could not be followed to its end from this computer/)
    await eventually(() => running() === '9.9.2' && switchNow().outcome === 'done', 30_000)
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
  }, 90_000 * SLOW)

  // #1903: the hub died mid-update; the machine finishes, and the next hub that links reads how it ended, once
  it('finishes when the hub is gone after the handover, and a hub that links later reads the outcome, once', async () => {
    await installedAndRunning()
    void update('9.9.2', {}, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await eventually(() => existsSync(remote('switch.json')) && switchNow().outcome === 'done', 30_000)
    expect(running()).toBe('9.9.2')
    const next = control().c
    const first = await readSwitchStatus(next)
    expect(first).toMatchObject({ outcome: 'done', to: { version: '9.9.2' } })
    expect(first?.seen).toBeUndefined()
    await readSwitchStatus(next, first!.id)
    expect(await readSwitchStatus(next)).toMatchObject({ outcome: 'done', seen: true })
  }, 90_000 * SLOW)

  it('a switcher killed before the switch is finished by the next start: nothing was switched, the old version runs', async () => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'stop' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('stop')
    tell({})
    await startThere()
    expect(switchNow()).toMatchObject({ outcome: 'failed', interrupted: true })
    expect(running()).toBe('9.9.1')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  it('a switcher killed between the switch and the check is finished by the next start: the old version is put back and runs', async () => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'start 9.9.2' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('start')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.2 ${NODE_V}\n`)
    tell({})
    // Nothing runs there (no start under way, no host holding the folder): 9.9.2 is asked once, not for the switch's two checks (#2697)
    const before = asked('9.9.2')
    await startThere()
    expect(asked('9.9.2') - before).toBe(1)
    expect(switchNow()).toMatchObject({ outcome: 'put_back', interrupted: true })
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(running()).toBe('9.9.1')
  }, 90_000 * SLOW)

  it('a switcher killed between the switch and the check, finished while a start is under way there: 9.9.2 is asked while it lasts', async () => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'start 9.9.2' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('start')
    tell({})
    // A start under way, by its record: a process that wrote it and lives until its input ends
    const mark = `const { markStarting } = await import(${JSON.stringify(pathToFileURL(SERVE_MJS).href)}); markStarting(process.argv[1]); process.stdout.write('marked'); process.stdin.on('end', () => process.exit(0)).resume()`
    const starter = spawn(process.execPath, ['--input-type=module', '-e', mark, data()], { stdio: ['pipe', 'pipe', 'inherit'] })
    const ended = new Promise((resolve) => starter.once('exit', resolve))
    const marked = await Promise.race([new Promise((resolve) => starter.stdout.once('data', () => resolve(true))), ended.then(() => false)])
    expect(marked, 'the starter wrote its record').toBe(true)
    try {
      const before = asked('9.9.2')
      const finished = startThere()
      await eventually(() => asked('9.9.2') - before >= 2)
      starter.stdin.end()
      await ended
      await finished
    } finally {
      starter.stdin.end()
    }
    expect(switchNow()).toMatchObject({ outcome: 'put_back', interrupted: true })
    expect(running()).toBe('9.9.1')
  }, 90_000 * SLOW)

  /*
   * #1907: killed once it wrote `check`, the new host already answering. A later start or status read (hours later) found
   * a switch with no outcome and put the old version back, stopping a host that worked
   */
  it.each(['a start there', 'a status read'])('a switcher killed at the check while the new version answers is finished forward by %s: it keeps serving', async (by) => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'connection 9.9.2' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('check')
    tell({})
    if (by === 'a start there') await startThere()
    else expect(await readSwitchStatus(control().c)).toMatchObject({ outcome: 'done', interrupted: true })
    expect(switchNow()).toMatchObject({ outcome: 'done', interrupted: true })
    expect(running()).toBe('9.9.2')
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.2 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  /*
   * #1907: a version from before the switch asks no switch before it starts. Started between the stop and the new start
   * (the sign-in task, the person, a hub on it), it held the folder; the new version did not answer and the old was put back
   */
  it('stops a host of the old version that was started during the switch by one that does not ask, and the update goes through', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_HOLD: 'stopped', FAKE_NO_GATE: '9.9.1' })
    await eventually(() => existsSync(data('holding')), 30_000)
    expect(switchNow().step).toBe('stop')
    await startThere()
    expect(running()).toBe('9.9.1')
    writeFileSync(data('release'), 'go')
    expect(await done).toMatchObject({ current: { version: '9.9.2' } })
    expect(running()).toBe('9.9.2')
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.1', 'stop 9.9.1 (for update)', 'start 9.9.2'])
    expect(switchNow()).toMatchObject({ outcome: 'done', startedMeanwhile: '9.9.1' })
  }, 120_000 * SLOW)

  /*
   * #1907: a switcher died at the start and nobody finished its switch; then someone started the old version with its
   * own CLI, which asks no switch. The next reader stopped that host and started it again. It now leaves it serving
   */
  it('a reader finishing a dead switch leaves serving an old host someone started meanwhile, and puts the pointers back', async () => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'start 9.9.2' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('start')
    tell({})
    // 9.9.1 started by hand: a fake version's host is its `running` file
    writeFileSync(data('running'), '9.9.1')
    const before = events()
    expect(await readSwitchStatus(control().c)).toMatchObject({ outcome: 'put_back', kept: '9.9.1', interrupted: true })
    // Nothing stopped, nothing started again
    expect(events()).toEqual(before)
    expect(running()).toBe('9.9.1')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  it('refuses a second update, and starts no host, while a live switcher is between its stop and its start', async () => {
    await installedAndRunning()
    const first = update('9.9.2', { FAKE_HOLD: 'stop' })
    await eventually(() => existsSync(data('holding')), 30_000)
    const runner = readFileSync(remote('switch.runner'), 'utf8')
    const second = update('9.9.3', { FAKE_HOLD: 'stop' })
    await expect(second.done).rejects.toThrow(/^An update of box started from \S+ at \d\d:\d\d is still running; try again when it ends$/)
    // #1907: refused before it held its link or said `stop`, and the machine's record of who reads the switch is as it was
    expect(second.seen).not.toContain('hold')
    expect(second.seen).not.toContain('stop')
    expect(readFileSync(remote('switch.runner'), 'utf8')).toBe(runner)
    await expect(control().t.startHost()).rejects.toBeInstanceOf(SwitchUnderWay)
    writeFileSync(data('release'), 'go')
    expect(await first.done).toMatchObject({ current: { version: '9.9.2' } })
    expect(running()).toBe('9.9.2')
  }, 120_000 * SLOW)

  it('rolls back one step, run by the version that runs now: previous becomes current, and there is no previous left to go back to', async () => {
    await installedAndRunning()
    await update('9.9.2').done
    rmSync(data('events'))
    const { c, seen } = control()
    const r = await rollbackRemote(c, { current: { version: '9.9.2', node: NODE_V }, previous: { version: '9.9.1', node: NODE_V } })
    expect(r).toMatchObject({ current: { version: '9.9.1', node: NODE_V }, previous: null })
    expect(seen.at(0)).toBe('hold')
    expect(events()).toEqual(['stop 9.9.2 (for update)', 'start 9.9.1'])
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(existsSync(remote('previous'))).toBe(false)
    // The newer version stays on disk, so updating again does not download it again
    expect(existsSync(remote('versions', '9.9.2', 'install.json'))).toBe(true)
    const hits = reg.hits.length
    await update('9.9.2').done
    expect(reg.hits.slice(hits).filter((h) => h.endsWith('.tgz'))).toEqual([])
  }, 90_000 * SLOW)

  it('a first update over an install of its own (npm) leaves nothing to point back to when it fails', async () => {
    const { seen, done } = update('9.9.2', { FAKE_BROKEN: '9.9.2' })
    await expect(done).rejects.toThrow(/did not start on box .*; the Centralu that was there is back in place/)
    expect(seen).toContain('roll_back')
    // No pointer and no launcher: the lookup finds whatever ran there before
    expect(existsSync(remote('current'))).toBe(false)
    expect(existsSync(remote('bin', 'centralu'))).toBe(false)
  }, 60_000 * SLOW)

  it('uninstalls: stops the host, removes <data>/remote, keeps the rest of the data', async () => {
    await installedAndRunning()
    writeFileSync(data('serve.json'), '{"token":"t"}')
    // A host that will not stop keeps its files: on Windows they could not all be removed anyway
    await expect(uninstallRemote(control({ FAKE_STOP_FAILS: '1' }).c)).rejects.toThrow(/could not be stopped/)
    expect(existsSync(remote('versions', '9.9.1', 'install.json'))).toBe(true)
    writeFileSync(data('running'), '9.9.1')
    writeFileSync(data('autostart'), 'on')
    rmSync(data('events'))
    const { c, seen } = control()
    expect(await uninstallRemote(c)).toEqual({ stopped: true })
    expect(seen).toEqual(['hold', 'stop', 'autostart', 'remove'])
    // The boot entry goes, through the Centralu it would start, after the host stopped and before its files go
    expect(events()).toEqual(['stop 9.9.1', 'autostart remove'])
    expect(existsSync(data('autostart'))).toBe(false)
    expect(existsSync(remote())).toBe(false)
    expect(existsSync(data('serve.json'))).toBe(true)
    expect(running()).toBeNull()
  }, 60_000 * SLOW)

  it('does not uninstall when the boot entry would not go: it would start a launcher that is gone at every boot', async () => {
    await installedAndRunning()
    writeFileSync(data('autostart'), 'on')
    await expect(uninstallRemote(control({ FAKE_AUTOSTART_FAILS: '1' }).c)).rejects.toThrow('Centralu on box could not remove its start at boot: Failed to connect to bus')
    expect(existsSync(remote('versions', '9.9.1', 'install.json'))).toBe(true)
    expect(existsSync(data('autostart'))).toBe(true)
  }, 60_000 * SLOW)

  it('uninstalls a version that predates --autostart: it cannot have written an entry from here', async () => {
    await installedAndRunning()
    const { c, seen } = control({ FAKE_NO_AUTOSTART: '1' })
    expect(await uninstallRemote(c)).toEqual({ stopped: true })
    expect(seen).toEqual(['hold', 'stop', 'autostart', 'remove'])
    expect(existsSync(remote())).toBe(false)
  }, 60_000 * SLOW)
})
