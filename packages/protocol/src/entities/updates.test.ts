import { describe, expect, it } from 'vitest'
import { applyOffer, applyVerdict, installedUpdate, type UpdateStatus } from './updates.js'

const installed: UpdateStatus = {
  current: '0.1.0-beta.10',
  latest: '0.1.0-beta.11',
  newer: true,
  auto: true,
  autoApply: true,
  phase: 'restart_required',
  error: null,
  checkedAt: 1,
}
const OLD_WINDOW = '0.1.0-beta.10'
const ready = { ready: true, version: '0.1.0-beta.11' }

describe('external installs', () => {
  it('offers the newer bundle on disk even before an npm status arrives', () => {
    const disk = { ready: true, version: '0.1.0-beta.11' }
    const update = installedUpdate(null, OLD_WINDOW, disk)!
    expect(update.phase).toBe('restart_required')
    expect(update.latest).toBe(disk.version)
    expect(update.autoApply).toBe(false)
    expect(applyOffer(update, OLD_WINDOW, disk)).toEqual({ kind: 'apply' })
    expect(installedUpdate({ ...installed, phase: 'idle', latest: OLD_WINDOW }, OLD_WINDOW, disk)?.latest).toBe(disk.version)
  })

  it('keeps automatic apply consent and refuses equal, older or unknown disk versions', () => {
    for (const disk of [undefined, null, { ready: false, version: '9.0.0' }, { ready: true }, { ready: true, version: OLD_WINDOW }, { ready: true, version: '0.1.0-beta.9' }]) {
      expect(installedUpdate(installed, OLD_WINDOW, disk)).toBe(installed)
    }
    const disk = { ready: true, version: '0.1.0-beta.12' }
    for (const phase of ['updating', 'waiting_for_npm'] as const) {
      const busy = { ...installed, phase }
      expect(installedUpdate(busy, OLD_WINDOW, disk)).toBe(busy)
    }
    expect(installedUpdate(installed, OLD_WINDOW, disk)).toMatchObject({ phase: 'restart_required', latest: disk.version, autoApply: true })
  })

  it('offers the release the host found past the build on disk, and the disk build once it is not past it', () => {
    const disk = { ready: true, version: '0.1.0-beta.11' }
    const past: UpdateStatus = { ...installed, phase: 'idle', latest: '0.1.0-beta.12' }
    expect(installedUpdate(past, OLD_WINDOW, disk)).toBe(past)
    for (const latest of ['0.1.0-beta.11', '0.1.0-beta.10']) {
      expect(installedUpdate({ ...past, latest, newer: latest !== OLD_WINDOW }, OLD_WINDOW, disk)).toMatchObject({ phase: 'restart_required', latest: disk.version })
    }
    expect(installedUpdate({ ...past, phase: 'failed', error: 'EACCES' }, OLD_WINDOW, disk)).toMatchObject({ phase: 'restart_required', latest: disk.version, error: 'EACCES' })
  })
})

describe('applyOffer', () => {
  it('offers "Apply now" when a relaunch starts the installed build', () => {
    expect(applyOffer(installed, OLD_WINDOW, ready)).toEqual({ kind: 'apply' })
  })

  it('keeps "restart" where the platform cannot relaunch, or the bundle was not replaced, with the reason', () => {
    expect(applyOffer(installed, OLD_WINDOW, undefined)).toEqual({ kind: 'restart' })
    expect(applyOffer(installed, OLD_WINDOW, { ready: false, reason: 'did not replace' })).toEqual({ kind: 'restart', reason: 'did not replace' })
  })

  it('offers Apply now only into the installed version, read from the bundle, and only forward', () => {
    const host = { ...installed, latest: '0.3.0' }
    expect(applyOffer(host, '0.2.0', { ready: true, version: '0.0.5' })).toMatchObject({ kind: 'restart', reason: expect.stringContaining('0.0.5, not newer') })
    expect(applyOffer(host, '0.2.0', { ready: true, version: '0.2.0' })).toMatchObject({ kind: 'restart' })
    expect(applyOffer(host, '0.2.0', { ready: true, version: '0.2.5' })).toMatchObject({ kind: 'restart', reason: expect.stringContaining('not the installed 0.3.0') })
    expect(applyOffer(host, '0.2.0', { ready: true })).toMatchObject({ kind: 'restart' })
    expect(applyOffer(host, '0.2.0', { ready: true, version: '0.3.0' })).toEqual({ kind: 'apply' })
    expect(applyOffer(host, '0.2.0', { ready: true, version: 'v0.3.0+abc' })).toEqual({ kind: 'apply' })
    const local = { ...installed, latest: '0.4.0-beta.3.local.2' }
    expect(applyOffer(local, '0.4.0-beta.3.local.1', { ready: true, version: '0.4.0-beta.3.local.2' })).toEqual({ kind: 'apply' })
    expect(applyOffer(local, '0.4.0-beta.3.local.3', { ready: true, version: '0.4.0-beta.3.local.2' })).toEqual({ kind: 'current' })
    expect(applyOffer({ ...installed, latest: '0.4.0-beta.3' }, '0.4.0-beta.3.local.1', { ready: true, version: '0.4.0-beta.3' })).toEqual({ kind: 'current' })
  })

  it('offers nothing to a window that already runs the installed version', () => {
    expect(applyOffer(installed, '0.1.0-beta.11', ready)).toEqual({ kind: 'current' })
  })
})

describe('applyVerdict', () => {
  it('is ready exactly when the update line offers Apply now', () => {
    expect(applyOffer(installed, OLD_WINDOW, ready)).toEqual({ kind: 'apply' })
    expect(applyVerdict(installed, OLD_WINDOW, ready)).toEqual({ ready: true, version: installed.latest })
    expect(applyVerdict(null, OLD_WINDOW, { ready: true, version: '0.1.0-beta.12' })).toEqual({ ready: true, version: '0.1.0-beta.12' })
    expect(applyVerdict({ ...installed, phase: 'idle', latest: '0.1.0-beta.12' }, OLD_WINDOW, ready)).toEqual({ ready: true, version: '0.1.0-beta.11' })
  })

  it('says why not, for every case the button is not offered', () => {
    const cases: [Parameters<typeof applyVerdict>, string][] = [
      [[installed, OLD_WINDOW, null], 'cannot relaunch itself'],
      [[null, OLD_WINDOW, { ready: false }], 'No update is installed'],
      [[{ ...installed, phase: 'idle' }, OLD_WINDOW, { ready: false }], 'No update is installed'],
      [[installed, OLD_WINDOW, { ready: true, version: '0.0.5' }], 'not newer than this window'],
      [[{ ...installed, phase: 'updating' }, OLD_WINDOW, ready], 'still running'],
      [[installed, installed.latest!, ready], 'already runs'],
      [[installed, OLD_WINDOW, { ready: false, reason: 'the bundle was not replaced' }], 'the bundle was not replaced'],
    ]
    for (const [args, why] of cases) {
      const v = applyVerdict(...args)
      expect(v.ready).toBe(false)
      expect(v.ready === false && v.reason).toContain(why)
    }
  })
})
