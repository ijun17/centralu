import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hungHolderAlive, hungListening } from '../links/fake-registry.test-helpers.js'
import { parseStopLine, readSwitchStatus, stopRemoteHost, wayBack, type HostControl } from './update.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { handOverAnswered, NODE_V, updateOverFakeSsh } from './update.test-helpers.js'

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

describe('wayBack', () => {
  const at = (version: string) => ({ version, node: NODE_V })
  it.each([
    { next: '9.9.0-beta.2', current: '9.9.0-beta.1', previous: '9.9.0-beta.0', back: '9.9.0-beta.1' },
    { next: '9.9.0-beta.2', current: '9.9.0-beta.2', previous: '9.9.0-beta.1', back: '9.9.0-beta.1' },
    { next: '9.9.0-beta.2', current: '9.9.0-beta.1.local.1', previous: '9.9.0-beta.1', back: '9.9.0-beta.1' },
    { next: '9.9.0-beta.2', current: '9.9.0-beta.2.local.1', previous: '9.9.0-beta.2', back: null },
    { next: '9.9.0-beta.2', current: '9.9.0-beta.1.local.1', previous: null, back: null },
    { next: '9.9.0-beta.2', current: '9.9.0-beta.1.local.2', previous: '9.9.0-beta.1.local.1', back: null },
    { next: '9.9.0-beta.2.local.2', current: '9.9.0-beta.2.local.1', previous: '9.9.0-beta.2', back: '9.9.0-beta.2' },
    { next: '9.9.0-beta.2.local.1', current: '9.9.0-beta.2', previous: '9.9.0-beta.1', back: '9.9.0-beta.2' },
    { next: '9.9.0-beta.2', current: null, previous: null, back: null },
  ])('from $current over $previous to $next leads back to $back', ({ next, current, previous, back }) => {
    expect(wayBack(at(next), { current: current ? at(current) : null, previous: previous ? at(previous) : null })).toEqual(back ? at(back) : null)
  })
})

describe.skipIf(process.platform === 'win32')('update, rollback and uninstall over a fake ssh into a real sh', () => {
  const { data, remote, events, running, asked, control, update, installedAndRunning, switchNow, goneAfterHandover } = updateOverFakeSsh()

  it('installs beside, hands the switch to the machine, which stops the old host, switches, starts and checks the new one, then prunes', async () => {
    await installedAndRunning()
    const { seen, done } = update('9.9.2')
    const r = await done
    expect(r).toMatchObject({ current: { version: '9.9.2', node: NODE_V }, previous: { version: '9.9.1', node: NODE_V } })
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
    expect(running()).toBe('9.9.2')
    expect(seen.slice(0, 6)).toEqual(['preflight', 'registry', 'node', 'centralu', 'hold', 'stop'])
    expect(seen.at(-1)).toBe('prune')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.2 ${NODE_V}\n`)
    expect(readFileSync(remote('previous'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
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
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(existsSync(remote('previous'))).toBe(false)
    expect(readdirSync(remote('versions')).sort()).toEqual(['9.9.1', '9.9.2'])
  }, 60_000 * SLOW)

  it('says of a new version that ended after it started that it was not running, not that 30 s went by (#2722)', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_SILENT: '9.9.2' })
    await expect(done).rejects.toThrow(/Centralu 9\.9\.2 did not start on box \(it was not running when checked\); it runs Centralu 9\.9\.1 again\./)
    expect(running()).toBe('9.9.1')
  }, 60_000 * SLOW)

  it('ends a new version that took the lock and hung, by the pid its lock names, and the old one runs again', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_HANGS: '9.9.2' })
    const hung = () => Number(readFileSync(data('hung'), 'utf8'))
    try {
      await expect(done).rejects.toThrow(/Centralu 9\.9\.2 did not start on box \(the host did not answer within 30 s\); it runs Centralu 9\.9\.1 again\./)
      expect(asked('9.9.2')).toBeGreaterThanOrEqual(3)
      expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2', 'stop hung (for update)', 'start 9.9.1'])
      expect(running()).toBe('9.9.1')
      expect(await hungListening(data())).toBe(false)
    } finally {
      if (existsSync(data('hung')) && (await hungHolderAlive(data()))) {
        try {
          process.kill(hung(), 'SIGKILL')
        } catch {}
      }
    }
  }, 90_000 * SLOW)

  it('waits for a new version that copies its store for longer than the check, and keeps it (#2334)', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_COPIES: '9.9.2', FAKE_COPY_MS: '35000' })
    try {
      expect(await done).toMatchObject({ current: { version: '9.9.2', node: NODE_V }, previous: { version: '9.9.1', node: NODE_V } })
      expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
      expect(running()).toBe('9.9.2')
    } finally {
      if (existsSync(data('hung')) && (await hungHolderAlive(data()))) {
        try {
          process.kill(Number(readFileSync(data('hung'), 'utf8')), 'SIGKILL')
        } catch {}
      }
    }
  }, 120_000 * SLOW)

  it('does not say the old version runs again before it said hello, and says the stop before it failed', async () => {
    await installedAndRunning()
    const { done } = update('9.9.2', { FAKE_BROKEN: '9.9.2', FAKE_STOP_FAILS: '-', FAKE_SILENT: '9.9.1' })
    await expect(done).rejects.toThrow(
      /Centralu 9\.9\.2 did not start on box \(the host exited before it answered\), and putting back Centralu 9\.9\.1 failed too: it was not running when checked \(after Centralu on box could not be stopped: the host on 127\.0\.0\.1:4141 is still running\)\./,
    )
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  it('ends on the new version when the link drops once the old host stopped, with no command from the hub after it', async () => {
    await installedAndRunning()
    let down = false
    let handedOver = false
    const { send } = control()
    const dropped = () => new Error('ssh: connect to host box port 22: Connection timed out')
    const exec: HostControl['exec'] = async (cmd) => {
      if (down) throw dropped()
      const answer = await send(cmd)
      if (down) throw dropped()
      if (handOverAnswered(answer.stdout)) handedOver = true
      return answer
    }
    const { done } = update('9.9.2', { FAKE_HOLD: 'stopped' }, { exec, followMs: 3_000 })
    try {
      await eventually(() => handedOver && existsSync(data('holding')), 60_000)
    } finally {
      down = true
      writeFileSync(data('release'), 'go')
      await eventually(() => !existsSync(data('release')), 30_000)
    }
    await expect(done).rejects.toThrow(/could not be followed to its end from this computer/)
    await eventually(() => running() === '9.9.2' && switchNow().outcome === 'done', 30_000)
    expect(events()).toEqual(['stop 9.9.1 (for update)', 'start 9.9.2'])
  }, 90_000 * SLOW)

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

  it('is refused when another computer updated the machine while it waited, and leaves the version from there running (#3130)', async () => {
    await installedAndRunning()
    const updatedFromElsewhere = async () => {
      await update('9.9.3').done
      rmSync(data('events'))
      return null
    }
    const ours = update('9.9.2', {}, { beforeStop: updatedFromElsewhere })
    await expect(ours.done).rejects.toThrow(/^Another update of box, from \S+ at \d\d:\d\d, ended while this one waited; this one switched nothing\. Update it again if it is still needed$/)
    expect(ours.seen).not.toContain('hold')
    expect(events()).toEqual([])
    expect(running()).toBe('9.9.3')
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.3 ${NODE_V}\n`)
  }, 90_000 * SLOW)

  describe('an update handed over once the last one said its end and still holds its lock (#3112)', () => {
    const STILL_RUNNING = /^An update of box started from \S+ at \d\d:\d\d is still running; try again when it ends$/
    const tenSecondsPass = () => {
      const now = Date.now
      vi.spyOn(Date, 'now').mockImplementation(() => now() + 10_000)
    }
    afterEach(() => void vi.restoreAllMocks())

    async function nextUpdate({ atRefusal = () => {}, atReading = () => {} }: { atRefusal?: (refused: number, letGo: () => void) => void; atReading?: (reading: number) => void }) {
      await installedAndRunning()
      await update('9.9.2').done
      const letGo = () => rmSync(remote('switch.lock'), { force: true })
      writeFileSync(remote('switch.lock'), JSON.stringify({ id: switchNow().id, pid: process.pid, at: Date.now() }))
      let refused = 0
      let readings = 0
      const { send } = control()
      const exec: HostControl['exec'] = async (cmd) => {
        const r = await send(cmd)
        if (r.stdout.includes('"switchStatus":{')) atReading(++readings)
        if (r.stdout.includes('"reason":"busy"')) {
          refused++
          atRefusal(refused, letGo)
        }
        return r
      }
      return { done: update('9.9.3', {}, { exec }).done.finally(letGo), refused: () => refused }
    }

    it('goes through once the lock is let go', async () => {
      const next = await nextUpdate({ atRefusal: (refused, letGo) => void (refused === 2 && letGo()) })
      expect(await next.done).toMatchObject({ current: { version: '9.9.3' }, previous: { version: '9.9.2' } })
      expect(next.refused()).toBe(2)
      expect(running()).toBe('9.9.3')
    }, 90_000 * SLOW)

    it('is refused once ten seconds have passed and the lock is still held, with nothing switched', async () => {
      const next = await nextUpdate({ atRefusal: (refused) => void (refused === 2 && tenSecondsPass()) })
      await expect(next.done).rejects.toThrow(STILL_RUNNING)
      expect(next.refused()).toBe(2)
      expect(running()).toBe('9.9.2')
    }, 90_000 * SLOW)

    it('is not handed over again when the refusal took the ten seconds in which the machine may still begin it', async () => {
      const next = await nextUpdate({ atRefusal: tenSecondsPass })
      await expect(next.done).rejects.toThrow(STILL_RUNNING)
      expect(next.refused()).toBe(1)
    }, 90_000 * SLOW)

    it.each([
      ['while it waited', 1, 0],
      ['right before the hand-over', 2, 1],
    ])('is refused at once when another computer began its update %s', async (_when, began, refusals) => {
      const next = await nextUpdate({
        atReading: (reading) =>
          reading === began &&
          writeFileSync(remote('switch.json'), JSON.stringify({ ...switchNow(), id: 'switch-test-0002', by: 'other-hub', step: 'stop', startedAt: 1, outcome: undefined })),
      })
      await expect(next.done).rejects.toThrow(/^An update of box started from other-hub at /)
      expect(next.refused()).toBe(refusals)
      expect(running()).toBe('9.9.2')
    }, 90_000 * SLOW)
  })
})
