/* Rollback and uninstall over a fake ssh into a real sh (plan §10.5; the harness: update.test-helpers.ts) */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rollbackRemote, uninstallRemote } from './update.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { NODE_V, updateOverFakeSsh } from './update.test-helpers.js'

describe.skipIf(process.platform === 'win32')('update, rollback and uninstall over a fake ssh into a real sh (plan §10.5): rollback and uninstall', () => {
  const { data, remote, events, running, control, update, installedAndRunning, registry } = updateOverFakeSsh()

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
    const hits = registry().hits.length
    await update('9.9.2').done
    expect(registry().hits.slice(hits).filter((h) => h.endsWith('.tgz'))).toEqual([])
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
