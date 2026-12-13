import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { SwitchUnderWay } from '../links/tunnel.js'
import { readSwitchStatus } from './update.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { NODE_V, SERVE_MJS, updateOverFakeSsh } from './update.test-helpers.js'

describe.skipIf(process.platform === 'win32')('update, rollback and uninstall over a fake ssh into a real sh (plan §10.5) when its switcher is stopped or crossed', () => {
  const { data, remote, events, running, asked, control, tell, update, startThere, installedAndRunning, switchNow, goneAfterHandover, killSwitcher } = updateOverFakeSsh()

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

  it('a reader finishing a dead switch leaves serving an old host someone started meanwhile, and puts the pointers back', async () => {
    await installedAndRunning()
    void update('9.9.2', { FAKE_HOLD: 'start 9.9.2' }, { exec: goneAfterHandover() }).done.catch(() => undefined)
    await killSwitcher('start')
    tell({})
    writeFileSync(data('running'), '9.9.1')
    const before = events()
    expect(await readSwitchStatus(control().c)).toMatchObject({ outcome: 'put_back', kept: '9.9.1', interrupted: true })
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
    expect(second.seen).not.toContain('hold')
    expect(second.seen).not.toContain('stop')
    expect(readFileSync(remote('switch.runner'), 'utf8')).toBe(runner)
    await expect(control().t.startHost()).rejects.toBeInstanceOf(SwitchUnderWay)
    writeFileSync(data('release'), 'go')
    expect(await first.done).toMatchObject({ current: { version: '9.9.2' } })
    expect(running()).toBe('9.9.2')
  }, 120_000 * SLOW)
})
