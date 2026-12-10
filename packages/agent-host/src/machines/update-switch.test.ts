/* Update over a fake ssh into a real sh (plan §10.5): the hub hands the switch to the machine, and what the machine does with it (update.test-helpers.ts) */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hungHolderAlive, hungListening } from '../links/fake-registry.test-helpers.js'
import { parseStopLine, readSwitchStatus, stopRemoteHost, type HostControl } from './update.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { NODE_V, updateOverFakeSsh } from './update.test-helpers.js'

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
  const { data, remote, events, running, asked, control, update, installedAndRunning, switchNow, goneAfterHandover } = updateOverFakeSsh()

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
})
