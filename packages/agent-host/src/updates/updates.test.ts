import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { APP_VERSION, type UpdateStatus } from '@cc/protocol'

/** The release this build is in these tests: a source tree carries the placeholder 0.0.0-dev (#1501), older than all */
const RELEASE = '0.1.0-beta.20'
import { installedCopyVersionSource, npmMachine, type Platform } from '../os.js'
import { resolveCommand } from '../tool-launch.js'
import { UpdateService, hubUpdatesMachines } from './updates.js'
import { commandFor, existingCopy, failureDetail, failureLine, platformPackage, readInstalledCopyVersion, runCommand, type GlobalPackage, type LatestResult } from './updates-machine.js'
import { installedCopyPath } from '../os.js'

/** The global npm package's launcher the fake `npm root -g` finds */
const LAUNCHER = '/prefix/node_modules/centralu/bin/centralu.mjs'
const INSTALL: [string, string[]] = ['/host/node', [LAUNCHER, 'install']]
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { bundleVersionCommand, installedPaths, TARGETS, targetFor } from '../../../../packaging/npm/centralu/bin/platform.mjs'

/**
 * Checking for and installing app updates (issue #43).
 *
 * **None of these tests reach out to the registry or run `npm i -g`.** Both pass only through
 * injected seams, and that is the guarantee that this file cannot alter this machine.
 */
function make(
  opts: {
    fetchLatest?: (timeoutMs: number) => Promise<LatestResult>
    registry?: string | null
    run?: (file: string, args: string[]) => Promise<void>
    autoApply?: boolean
    installedCopy?: string | null
    installedCopyVersion?: (copy: string) => string | null
    wait?: (ms: number) => Promise<void>
    now?: () => number
    schedule?: (fn: () => void, ms: number) => () => void
    /** The version the build carries; RELEASE when not given, `null` for the build's own (`APP_VERSION`) */
    current?: string | null
    build?: string
    globalPackage?: () => Promise<GlobalPackage | null>
  } = {},
) {
  const published: UpdateStatus[] = []
  const calls: [string, string[]][] = []
  const saved: boolean[] = []
  let registry = opts.registry ?? null
  let fetches = 0
  let now = 1000
  /** The version the last fake `npm i -g` that worked installed, with its platform package (#2282) */
  let npmInstalled: string | null = null
  const svc = new UpdateService((s) => published.push(s), {
    ...(opts.current === null ? {} : { current: opts.current ?? RELEASE }),
    ...(opts.build === undefined ? {} : { build: opts.build }),
    fetchLatest: async (timeoutMs): Promise<LatestResult> => {
      fetches++
      if (opts.fetchLatest) return opts.fetchLatest(timeoutMs)
      return registry === null ? { ok: false, reason: 'Could not reach the registry' } : { ok: true, version: registry }
    },
    run: async (file, args) => {
      calls.push([file, args])
      await (opts.run?.(file, args) ?? Promise.resolve())
      if (file === 'npm' && args[0] === 'i') npmInstalled = args.at(-1)?.replace(/^centralu@/, '') ?? null
    },
    installedCopy: () => opts.installedCopy ?? null,
    installedCopyVersion: opts.installedCopyVersion ?? (() => null),
    readAutoApply: () => opts.autoApply ?? false,
    writeAutoApply: (enabled) => saved.push(enabled),
    wait: opts.wait,
    now: opts.now ?? (() => now),
    schedule: opts.schedule ?? (() => () => {}),
    globalPackage: opts.globalPackage ?? (async () => ({ launcher: LAUNCHER, version: null, platform: { name: '@centralu/linux-x64', version: npmInstalled } })),
    node: '/host/node',
  })
  return {
    svc,
    published,
    calls,
    saved,
    elapse: (ms: number) => { now += ms },
    get fetches() {
      return fetches
    },
    offer: (v: string | null) => {
      registry = v
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

/** Waits until state settles into shape — installation finishes after this returns */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('UpdateService', () => {
  describe('fresh install target (#635)', () => {
    it.each([false, true])('installs the newest of two releases in one pass (auto-apply=%s)', async (automatic) => {
      const h = make({ registry: '9999.0.1' })
      await h.svc.check(true)
      h.elapse(60_000)
      h.offer('9999.0.2')
      if (automatic) h.svc.setAutoApply(true)
      else void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.2']]])
      expect(h.published).toContainEqual(expect.objectContaining({ phase: 'updating', latest: '9999.0.2' }))
      void h.svc.apply()
      await h.svc.check(true)
      await settle()
      expect(h.calls).toHaveLength(1)
    })

    it('reuses the successful check that just triggered auto-apply (#636 review)', async () => {
      const fetchLatest = vi.fn().mockResolvedValue({ ok: true, version: '9999.0.2' })
      const h = make({ autoApply: true, fetchLatest })
      await h.svc.check(false)
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(fetchLatest.mock.calls).toEqual([[3000]])
      expect(h.calls[0]?.[1]).toContain('centralu@9999.0.2')
    })

    it.each([0, 1, 30_000, 59_999, 60_000, 60_001, 120_000])('refreshes only when the successful check is at least one minute old: %s ms (#636 review)', async (age) => {
      const fetchLatest = vi.fn().mockResolvedValue({ ok: true, version: '9999.0.2' })
      const h = make({ fetchLatest })
      await h.svc.check(false)
      h.elapse(age)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(fetchLatest.mock.calls).toEqual(age < 60_000 ? [[3000]] : [[3000], [8000]])
    })

    it('falls back visibly to the stored version when the refresh fails, including after npm retries', async () => {
      let attempts = 0
      const h = make({ registry: '9999.0.1', run: async () => {
        if (++attempts === 1) throw new Error('ETARGET')
      }, wait: async () => {} })
      await h.svc.check(true)
      h.elapse(60_000)
      h.offer(null)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls.every(([, args]) => args.includes('centralu@9999.0.1'))).toBe(true)
      const notice = 'Could not refresh latest (Could not reach the registry); using previously checked 9999.0.1.'
      expect(h.svc.current().error).toBe(notice)
      expect(h.published).toContainEqual(expect.objectContaining({ phase: 'waiting_for_npm', error: expect.stringContaining(notice) }))
      expect(h.published).toContainEqual(expect.objectContaining({ phase: 'updating', error: notice }))
    })

    it.each(['9999.0.0', RELEASE, '0.0.1'])('keeps the stored newer release when a stale edge returns %s (#636 review)', async (fresh) => {
      const h = make({ registry: '9999.0.1' })
      await h.svc.check(true)
      h.elapse(60_000)
      h.offer(fresh)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.1']]])
      expect(h.svc.current()).toMatchObject({ latest: '9999.0.1', newer: true })
    })

    it.each([false, true])('ordinary checks follow a dist-tag rollback (forced=%s, #636 rollback)', async (force) => {
      const h = make({ registry: '9999.0.1' })
      await h.svc.check(true)
      h.elapse(6 * 3600_000)
      h.offer(RELEASE)
      await h.svc.check(force)
      expect(h.svc.current()).toMatchObject({ latest: RELEASE, newer: false, phase: 'idle' })
      expect(h.calls).toEqual([])
    })

    it.each([60_000, 1800_000, 3599_999, 3600_000, 3600_001, 7200_000])('limits install-time stale-edge protection to a stored age of less than one hour: %s ms (#636 rollback)', async (age) => {
      const h = make({ registry: '9999.0.2' })
      await h.svc.check(true)
      h.elapse(age)
      h.offer('9999.0.1')
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      const target = age < 3600_000 ? '9999.0.2' : '9999.0.1'
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${target}`]]])
      expect(h.svc.current().latest).toBe(target)
    })

    it.each([RELEASE, '0.0.1'])('does not install when an old stored version is replaced by a fresh tag at %s (#636 rollback)', async (fresh) => {
      const h = make({ registry: '9999.0.1' })
      await h.svc.check(true)
      h.elapse(3600_001)
      h.offer(fresh)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('idle'))
      expect(h.svc.current()).toMatchObject({ latest: fresh, newer: false })
      expect(h.calls).toEqual([])
    })

    it('retaining a newer install target does not renew when it was actually seen (#636 rollback)', async () => {
      let fails = true
      const h = make({ registry: '9999.0.2', run: async () => {
        if (fails) throw new Error('EACCES')
      } })
      await h.svc.check(true)
      const checkedAt = h.svc.current().checkedAt
      h.elapse(3599_999)
      h.offer('9999.0.1')
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
      expect(h.svc.current().checkedAt).toBe(checkedAt)
      h.elapse(2)
      fails = false
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls[1]?.[1]).toContain('centralu@9999.0.1')
    })

    // A release past the one that failed moves past its failure, and the same one keeps it (#2282, 'a release past the one that failed is offered')
    it.each([null])('keeps install errors through a forced check answering %s until another install (#636 review)', async (registry) => {
      let fails = true
      const h = make({ registry: '9999.0.1', run: async () => {
        if (fails) throw new Error('EACCES: install denied')
      } })
      await h.svc.check(true)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
      // Every status, including the in-flight one, must keep the failure visible.
      h.offer(registry)
      const original = h.svc.current()
      const before = h.published.length
      await h.svc.check(true)
      expect(h.published.slice(before).every((s) => s.phase === 'failed' && s.error === original.error)).toBe(true)
      expect(h.svc.current()).toMatchObject({ phase: 'failed', error: original.error })
      fails = false
      await expect(h.svc.apply()).resolves.toMatchObject({ phase: 'updating', error: null })
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
    })

    it('serializes an older check, a fresh lookup and duplicate clicks without changing an active target', async () => {
      const old = deferred<LatestResult>()
      const fresh = deferred<LatestResult>()
      const npm = deferred<void>()
      const fetchLatest = vi.fn()
        .mockResolvedValueOnce({ ok: true, version: '9999.0.1' })
        .mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
      const h = make({ fetchLatest, run: () => npm.promise })
      await h.svc.check(true)
      h.elapse(60_000)
      const checking = h.svc.check(true)
      void h.svc.apply()
      void h.svc.apply()
      old.resolve({ ok: true, version: '9999.0.2' })
      await vi.waitFor(() => expect(fetchLatest).toHaveBeenCalledTimes(3))
      expect(h.svc.current().phase).toBe('updating')
      void h.svc.apply()
      const during = h.svc.check(true)
      fresh.resolve({ ok: true, version: '9999.0.3' })
      // Both checks answer with the install's settled target, not a release seen on the way (#2131 review)
      expect(await checking).toMatchObject({ phase: 'updating', latest: '9999.0.3' })
      expect(await during).toMatchObject({ phase: 'updating', latest: '9999.0.3' })
      await vi.waitFor(() => expect(h.calls).toHaveLength(1))
      void h.svc.apply()
      await h.svc.check(true)
      expect(fetchLatest).toHaveBeenCalledTimes(3)
      npm.resolve()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.3']]])
    })

    it.each(['lookup', 'npm', 'retry'] as const)('starts no more commands or status events after shutdown during %s', async (stage) => {
      const gate = deferred<void>()
      let fetching = 0
      let commands = 0
      const h = make({ installedCopy: '/mock/Centralu', fetchLatest: async () => {
        if (++fetching === 2 && stage === 'lookup') await gate.promise
        return { ok: true, version: '9999.0.1' }
      }, run: async () => {
        if (stage === 'npm') await gate.promise
        if (stage === 'retry' && ++commands === 1) throw new Error('ETARGET')
      }, wait: () => gate.promise })
      await h.svc.check(true)
      h.elapse(60_000)
      void h.svc.apply()
      await vi.waitFor(() => {
        if (stage === 'lookup') expect(fetching).toBe(2)
        else if (stage === 'retry') expect(h.svc.current().phase).toBe('waiting_for_npm')
        else expect(h.calls).toHaveLength(1)
      })
      h.svc.stop()
      const events = h.published.length
      gate.resolve()
      await settle()
      void h.svc.apply()
      await h.svc.check(true)
      expect(h.calls).toHaveLength(stage === 'lookup' ? 0 : 1)
      expect(h.published).toHaveLength(events)
    })

    it('keeps the six-hour background interval and turning checks off does not cancel an install', async () => {
      let now = 100
      const h = make({ registry: '9999.0.1', now: () => now })
      await h.svc.check(false)
      for (const elapsed of [0, 1, 3600_000, 6 * 3600_000 - 1]) {
        now = 100 + elapsed
        await h.svc.check(false)
        expect(h.fetches).toBe(1)
      }
      now++
      await h.svc.check(false)
      expect(h.fetches).toBe(2)
      now += 60_000
      h.offer('9999.0.2')
      void h.svc.apply()
      await h.svc.setAuto(false)
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls[0]?.[1]).toContain('centralu@9999.0.2')
    })
  })

  /**
   * What is currently running is answered by a **build constant.**
   *
   * Not the workspace root's package.json — that one is private and is a version nobody installs,
   * so being wrong there causes nothing to happen. `APP_VERSION` guards that it matches the
   * published packages, checked by `tooling/brand.test.ts`.
   */
  it('the current version is the value the build carries', () => {
    expect(make({ current: null }).svc.current().current).toBe(APP_VERSION)
    expect(make().svc.current().current).toBe(RELEASE)
  })

  it('reports it when the registry has something newer (does not install it)', async () => {
    const h = make({ registry: '9999.0.0' })
    const s = await h.svc.check(true)
    expect(s.latest).toBe('9999.0.0')
    expect(s.newer).toBe(true)
    // Nothing happens just from finding out
    expect(s.phase).toBe('idle')
    expect(h.calls).toEqual([])
  })

  it('compares prereleases against each other too — #42 must not resurface here', async () => {
    const h = make({ registry: '0.1.0-beta.99' })
    expect((await h.svc.check(true)).newer).toBe(true)
  })

  /**
   * Failing to reach the registry is **not the same as "up to date."**
   *
   * And it does not erase what was found last time. Erasing it would mean a single network
   * hiccup makes the check undo its own earlier finding, and the screen would look as if nothing
   * had ever happened.
   */
  it('does not throw when the registry cannot be reached, and does not erase the previously known answer', async () => {
    const h = make({ registry: '9999.0.0' })
    await h.svc.check(true)
    h.offer(null)
    const s = await h.svc.check(true)
    expect(s.latest).toBe('9999.0.0')
    expect(s.newer).toBe(true)
    expect(s.error).toMatch(/registry/i)
  })

  /**
   * When turned off, **nothing is asked anywhere.**
   *
   * The screen calls `check(false)` every time the app opens. Without a guard there, this setting
   * would only block the periodic requests while still letting the once-at-startup call through —
   * a promise only half kept.
   */
  it('an automatic call does not reach the registry when auto-check is turned off', async () => {
    const h = make({ registry: '9999.0.0' })
    await h.svc.setAuto(false)
    const before = h.fetches
    await h.svc.check(false)
    expect(h.fetches).toBe(before)
    // A person clicking it still goes through
    await h.svc.check(true)
    expect(h.fetches).toBe(before + 1)
  })

  /**
   * Installation **names the exact version.**
   *
   * Calling `centralu update` looks like one line, but the judgment of what to install is made by
   * the runner already installed on the user's machine, and that copy's own comparison can be
   * wrong (#42) — answering "already up to date" while doing nothing is exactly the symptom of
   * that defect. Passing the version that was found by name skips that judgment entirely.
   */
  it("names the exact version found and installs it (does not go through the runner's own judgment)", async () => {
    const h = make({ registry: '9999.0.0' })
    await h.svc.check(true)
    expect((await h.svc.apply()).phase).toBe('updating')
    await settle()
    expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.0']])
    expect(h.svc.current().phase).toBe('restart_required')
  })

  it('records the reason when installation fails (does not silently revert)', async () => {
    const h = make({
      registry: '9999.0.0',
      run: async () => {
        throw new Error('EACCES: permission denied')
      },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(h.svc.current().phase).toBe('failed')
    expect(h.svc.current().error).toMatch(/EACCES/)
  })

  it('refreshes the installed copy after npm, through the launcher that npm just installed', async () => {
    const h = make({ registry: '9999.0.0', installedCopy: 'C:\\Users\\me\\AppData\\Local\\Programs\\Centralu' })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(h.calls).toEqual([
      ['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.0']],
      INSTALL,
    ])
    expect(h.svc.current().phase).toBe('restart_required')
  })

  it('when only the copy failed, says npm worked, names the copy and the command that finishes it', async () => {
    const copy = 'C:\\Users\\me\\AppData\\Local\\Programs\\Centralu'
    const h = make({
      registry: '9999.0.0',
      installedCopy: copy,
      run: async (file) => {
        if (file === '/host/node') throw new Error('Windows would not replace it — Centralu is probably still running.')
      },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    const s = h.svc.current()
    expect(s.phase).toBe('failed')
    expect(s.error).toContain('npm installed 9999.0.0')
    expect(s.error).toContain(copy)
    expect(s.error).toContain('still running')
    expect(s.error).toContain('"centralu install"')
  })

  /**
   * An install with nothing newer known refreshes before it refuses (#645). The stored answer may be
   * hours old, or absent with automatic checks off; and "up to date" is a result, never `failed` —
   * recorded as a failure it stayed on the line through every later check.
   */
  describe('install with nothing newer known (#645)', () => {
    it.each([true, false])('refreshes first and answers up to date as a result, not a failure (automatic checks=%s)', async (auto) => {
      const h = make({ registry: RELEASE })
      if (!auto) await h.svc.setAuto(false)
      const before = h.published.length
      const s = await h.svc.apply()
      expect(s).toMatchObject({ phase: 'idle', latest: RELEASE, newer: false, error: null })
      expect(h.fetches).toBe(1)
      expect(h.calls).toEqual([])
      // "Checking…" while it looks, never "Installing…" or "Update failed"
      expect(h.published.slice(before).map((p) => p.phase)).toEqual(['checking', 'idle'])
    })

    it('installs what the refresh finds when the stored answer said up to date', async () => {
      const h = make({ registry: RELEASE })
      await h.svc.check(true)
      h.elapse(3600_000)
      h.offer('9999.0.1')
      expect(await h.svc.apply()).toMatchObject({ phase: 'updating', latest: '9999.0.1', newer: true, error: null })
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.1']]])
    })

    it('an unreachable registry answers like a failed check, and the answer does not stick', async () => {
      const h = make({ registry: null })
      const s = await h.svc.apply()
      expect(s).toMatchObject({ phase: 'idle', latest: null, newer: false, error: 'Could not reach the registry' })
      expect(h.calls).toEqual([])
      h.offer('9999.0.1')
      expect(await h.svc.check(true)).toMatchObject({ phase: 'idle', latest: '9999.0.1', newer: true, error: null })
    })

    it('answers once the target is settled, before npm finishes', async () => {
      const npm = deferred<void>()
      const h = make({ registry: '9999.0.1', run: () => npm.promise })
      await h.svc.check(true)
      h.elapse(60_000)
      h.offer('9999.0.2')
      expect(await h.svc.apply()).toMatchObject({ phase: 'updating', latest: '9999.0.2' })
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.2']]])
      npm.resolve()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
    })
  })

  /**
   * What the installed copy holds decides only one thing: whether `centralu install` runs after npm
   * (#645). npm is the source of truth for releases, so any released version is replaced, a higher one
   * too (a release pulled from `latest` must not survive in /Applications). The one copy kept is a
   * maintainer's local build (`<base>.local.N`) newer than the target, waiting for "Apply now". A
   * version that cannot be read or is malformed is replaced, so a corrupt plist cannot block updates.
   */
  describe('the installed copy after npm (#645)', () => {
    const copy = '/Applications/Centralu.app'
    const target = '9999.0.1-beta.21'

    it.each([`${target}.local.1`, `${target}.local.12`])('a newer local build %s is kept: npm updates the package, the copy is not replaced', async (copyVersion) => {
      const h = make({ registry: target, installedCopy: copy, installedCopyVersion: () => copyVersion })
      await h.svc.check(true)
      await h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${target}`]]])
      expect(h.svc.current().error).toBe(`The local build ${copyVersion} at ${copy} is newer than ${target} and was kept.`)
    })

    it.each([
      // A release pulled from `latest`: a terminal `centralu update` put beta.22 there, then npm went back to beta.21
      '9999.0.1-beta.22',
      '9999.0.1',
      target,
      '9999.0.1-beta.20',
      // An older local build
      '9999.0.1-beta.20.local.9',
      // Unreadable or malformed: never a reason to keep the copy
      'garbage',
      '$(VERSION)',
      '9999.0.1-beta.21.local.0',
      '9999.0.1-beta.21.local.01',
      '9999.0.1.local.1',
      '9999.0.1-beta.21-local.1',
      '',
      null,
    ])('a copy at %s is replaced by the target', async (copyVersion) => {
      const h = make({ registry: target, installedCopy: copy, installedCopyVersion: () => copyVersion })
      await h.svc.check(true)
      await h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${target}`]], INSTALL])
      expect(h.svc.current().error).toBeNull()
    })

    it('reads the macOS bundle with the launcher\'s own command, and the version file on Windows', () => {
      const bundle = '/Applications/Centralu.app'
      const launcher = bundleVersionCommand(bundle) as { command: string; args: string[] }
      expect(launcher.command).toBe('/usr/bin/plutil')
      expect(installedCopyVersionSource(bundle, 'darwin')).toEqual({ kind: 'plutil', args: launcher.args })
      expect(installedCopyVersionSource(bundle, 'win32')).toEqual({ kind: 'file', name: 'centralu-version.txt' })
      expect(installedCopyVersionSource(bundle, 'linux')).toEqual({ kind: 'menu-entry' })
      const dir = mkdtempSync(join(tmpdir(), 'cc-installed-copy-'))
      try {
        expect(readInstalledCopyVersion(dir, 'win32')).toBeNull()
        writeFileSync(join(dir, 'centralu-version.txt'), '0.2.0-beta.21\n')
        expect(readInstalledCopyVersion(dir, 'win32')).toBe('0.2.0-beta.21')
        // Linux: the version of the npm package whose AppImage the menu entry starts (#1736)
        const pkg = join(dir, 'pkg dir')
        mkdirSync(pkg)
        writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@centralu/linux-x64', version: '0.2.0-beta.22' }))
        const entry = join(dir, 'centralu.desktop')
        writeFileSync(entry, `[Desktop Entry]\nType=Application\nExec="${join(pkg, 'Centralu.AppImage')}" %U\n`)
        expect(readInstalledCopyVersion(entry, 'linux')).toBe('0.2.0-beta.22')
        writeFileSync(entry, '[Desktop Entry]\nExec=centralu\n')
        expect(readInstalledCopyVersion(entry, 'linux')).toBeNull()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it.runIf(process.platform === 'darwin').each(['xml1', 'binary1'])('reads a %s Info.plist on macOS', (format) => {
      const dir = mkdtempSync(join(tmpdir(), 'cc-installed-copy-'))
      try {
        expect(readInstalledCopyVersion(dir, 'darwin')).toBeNull()
        mkdirSync(join(dir, 'Contents'))
        const plist = join(dir, 'Contents', 'Info.plist')
        writeFileSync(plist, [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<plist version="1.0">',
          '<dict>',
          '\t<key>CFBundleName</key>',
          '\t<string>Centralu</string>',
          '\t<key>CFBundleShortVersionString</key>',
          '\t<string>0.2.0-beta.21.local.1</string>',
          '</dict>',
          '</plist>',
          '',
        ].join('\n'))
        execFileSync('/usr/bin/plutil', ['-convert', format, plist])
        expect(readInstalledCopyVersion(dir, 'darwin')).toBe('0.2.0-beta.21.local.1')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  it('waits for npm to serve a just-published version, then installs that exact version', async () => {
    let tries = 0
    const h = make({
      registry: '9999.0.0',
      run: async (file) => {
        if (file === 'npm' && ++tries === 1) throw new Error('npm error code ETARGET\nnpm error notarget No matching version found')
      },
      wait: async () => {},
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(h.calls.filter(([file]) => file === 'npm')).toHaveLength(2)
    expect(h.published.some((s) => s.phase === 'waiting_for_npm' && s.error === 'Waiting for npm to serve 9999.0.0')).toBe(true)
    expect(h.svc.current().phase).toBe('restart_required')
  })

  it('ends the npm propagation wait at ten minutes instead of retrying forever', async () => {
    let elapsed = 0
    const h = make({
      registry: '9999.0.0',
      run: async () => { throw new Error('npm error code ETARGET') },
      now: () => elapsed,
      wait: async (ms) => { elapsed += ms },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(elapsed).toBe(10 * 60 * 1000)
    expect(h.calls).toHaveLength(21)
    expect(h.svc.current()).toMatchObject({ phase: 'failed', error: 'npm did not serve 9999.0.0 within 10 minutes: npm error code ETARGET' })
  })

  /**
   * npm 11's own stderr, recorded against a registry whose packument lists the version while its tarball answers 404 (#2279),
   * failing the way `runCommand` throws it. npm adds " - <error>" after the URL only when the 404's body has an `error`
   * field, as registry.npmjs.org's does and a mirror's may not
   */
  const npm404 = (url: string, said = ' - Not found') => {
    const stderr = [
      'npm error code E404',
      `npm error 404 Not Found - GET ${url}${said}`,
      'npm error 404',
      `npm error 404  'centralu@${url}' is not in this registry.`,
      'npm error 404',
      'npm error 404 Note that you can also install from a',
      'npm error 404 tarball, folder, http url, or git url.',
      'npm error A complete log of this run can be found in: /tmp/npm-cache/_logs/2026-11-14T22_28_21_124Z-debug-0.log',
    ].join('\n')
    return Object.assign(new Error(failureDetail('npm', stderr) ?? ''), { exitCode: 1, stderr })
  }
  const TARBALL = 'https://registry.npmjs.org/centralu/-/centralu-9999.0.0.tgz'

  it.each([
    ['registry.npmjs.org', ' - Not found'],
    ['a registry whose 404 has no error field', ''],
  ])('waits out a 404 on the tarball of the version it installs, which npm serves after the packument (%s)', async (_, said) => {
    let tries = 0
    const h = make({
      registry: '9999.0.0',
      run: async (file) => {
        if (file === 'npm' && ++tries === 1) throw npm404(TARBALL, said)
      },
      wait: async () => {},
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(h.published.some((s) => s.phase === 'waiting_for_npm' && s.error === 'Waiting for npm to serve 9999.0.0')).toBe(true)
    expect(h.svc.current().phase).toBe('restart_required')
  })

  it('ends a tarball 404 at ten minutes, saying the wait ran out and the line npm says it in', async () => {
    let elapsed = 0
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())
    const h = make({
      registry: '9999.0.0',
      run: async () => { throw npm404(TARBALL) },
      now: () => elapsed,
      wait: async (ms) => { elapsed += ms },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(elapsed).toBe(10 * 60 * 1000)
    expect(h.svc.current()).toMatchObject({ phase: 'failed', error: `npm did not serve 9999.0.0 within 10 minutes: npm error 404  'centralu@${TARBALL}' is not in this registry.` })
    expect(logged.mock.calls.filter(([line]) => String(line).startsWith('[updates] install failed'))).toEqual([['[updates] install failed: exit 1: npm error code E404']])
  })

  it.each([
    ['the packument', 'https://registry.npmjs.org/centralu'],
    ['another version', 'https://registry.npmjs.org/centralu/-/centralu-9998.0.0.tgz'],
    ['a prerelease of the version', 'https://registry.npmjs.org/centralu/-/centralu-9999.0.0-beta.1.tgz'],
    ['another package', 'https://registry.npmjs.org/left-pad/-/left-pad-9999.0.0.tgz'],
  ])('fails a 404 on %s at once, and logs it once', async (_, url) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const waits: number[] = []
      const h = make({
        registry: '9999.0.0',
        run: async () => { throw npm404(url) },
        now: () => waits.reduce((a, b) => a + b, 0),
        wait: async (ms) => { waits.push(ms) },
      })
      await h.svc.check(true)
      void h.svc.apply()
      await settle()
      expect(waits).toEqual([])
      expect(h.svc.current().phase).toBe('failed')
      expect(logged.mock.calls.filter(([line]) => String(line).startsWith('[updates] install failed'))).toEqual([['[updates] install failed: exit 1: npm error code E404']])
    } finally {
      logged.mockRestore()
    }
  })

  /**
   * #2282: npm skips an optional dependency whose tarball the edge does not serve yet and exits 0 (npm 8 to 11, measured
   * against a registry answering 404 for it), so the platform package is checked after npm, not read from its output
   */
  describe("npm exits 0 without this machine's platform package (#2282)", () => {
    /** The global package as `npm root -g` finds it after each fake npm: the platform package at `platform()` */
    const withPlatform = (platform: () => string | null, name = '@centralu/linux-x64') => async (): Promise<GlobalPackage> => ({ launcher: LAUNCHER, version: null, platform: { name, version: platform() } })

    it.each([
      ['left out', null],
      ['at the version installed before', '9998.0.0'],
    ])('waits for npm to serve it when it is %s, then installs', async (_, before) => {
      let npmRuns = 0
      const h = make({
        registry: '9999.0.0',
        installedCopy: '/Programs/Centralu',
        run: async (file) => {
          if (file === 'npm') npmRuns++
        },
        wait: async () => {},
        globalPackage: withPlatform(() => (npmRuns >= 2 ? '9999.0.0' : before)),
      })
      await h.svc.check(true)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
      expect(h.published.some((s) => s.phase === 'waiting_for_npm' && s.error === 'Waiting for npm to serve 9999.0.0')).toBe(true)
      // The copy is refreshed only from a package that has its app
      expect(h.calls.map(([f]) => f)).toEqual(['npm', 'npm', '/host/node'])
    })

    it('ends the wait at ten minutes, naming the platform package npm left out', async () => {
      let elapsed = 0
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => logged.mockRestore())
      const h = make({
        registry: '9999.0.0',
        installedCopy: '/Programs/Centralu',
        now: () => elapsed,
        wait: async (ms) => { elapsed += ms },
        globalPackage: withPlatform(() => null, '@centralu/win32-x64'),
      })
      await h.svc.check(true)
      void h.svc.apply()
      await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
      expect(elapsed).toBe(10 * 60 * 1000)
      expect(h.svc.current().error).toBe('npm did not serve 9999.0.0 within 10 minutes: npm installed centralu 9999.0.0 without @centralu/win32-x64@9999.0.0')
      expect(h.calls.every(([f]) => f === 'npm')).toBe(true)
    })

    it('waits only where the package lists a platform package for this machine', async () => {
      const waited = async (platform: GlobalPackage['platform']) => {
        const waits: number[] = []
        const elapsed = () => waits.reduce((a, b) => a + b, 0)
        const h = make({ registry: '9999.0.0', now: elapsed, wait: async (ms) => { waits.push(ms) }, globalPackage: async () => ({ launcher: LAUNCHER, version: '9999.0.0', platform }) })
        await h.svc.check(true)
        void h.svc.apply()
        await vi.waitFor(() => expect(['restart_required', 'failed']).toContain(h.svc.current().phase))
        return waits.length > 0
      }
      expect(await waited({ name: '@centralu/linux-x64', version: null })).toBe(true)
      // A machine it lists none for has none by design: nothing is looked for, so nothing waits ten minutes
      expect(await waited(null)).toBe(false)
    })

    it('a copy following the host fails at once with the same line, and leaves the copy alone', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => log.mockRestore())
      const waits: number[] = []
      const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', wait: async (ms) => { waits.push(ms) }, globalPackage: withPlatform(() => null) })
      await h.svc.followHost()
      expect(h.calls.map(([f]) => f)).toEqual(['npm'])
      expect(waits).toEqual([])
      expect(log.mock.calls.join(' ')).toContain(`npm installed centralu ${RELEASE} without @centralu/linux-x64@${RELEASE}`)
    })

    /** A global prefix laid out as npm leaves it: the launcher, its package.json, and the platform package nested under it */
    function prefix(o: { lists: string[]; installed?: string }) {
      const root = mkdtempSync(join(tmpdir(), 'cc-npm-root-'))
      onTestFinished(() => rmSync(root, { recursive: true, force: true }))
      const pkg = join(root, 'centralu')
      mkdirSync(join(pkg, 'bin'), { recursive: true })
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'centralu', version: '9999.0.0', optionalDependencies: Object.fromEntries(o.lists.map((n) => [n, '9999.0.0'])) }))
      writeFileSync(join(pkg, 'bin', 'centralu.mjs'), '')
      // npm leaves the scope folder behind, empty, when it skipped the package
      mkdirSync(join(pkg, 'node_modules', '@centralu'), { recursive: true })
      if (o.installed !== undefined) {
        mkdirSync(join(pkg, 'node_modules', '@centralu', 'linux-x64'))
        writeFileSync(join(pkg, 'node_modules', '@centralu', 'linux-x64', 'package.json'), JSON.stringify({ name: '@centralu/linux-x64', version: o.installed }))
      }
      return { launcher: join(pkg, 'bin', 'centralu.mjs'), manifest: join(pkg, 'package.json') }
    }

    it('finds the platform package the way the launcher does, and only where the package lists one', () => {
      const lists = ['@centralu/darwin-arm64', '@centralu/linux-x64']
      const there = prefix({ lists, installed: '9999.0.0' })
      expect(platformPackage(there.launcher, there.manifest, 'linux-x64')).toEqual({ name: '@centralu/linux-x64', version: '9999.0.0' })
      const skipped = prefix({ lists })
      expect(platformPackage(skipped.launcher, skipped.manifest, 'linux-x64')).toEqual({ name: '@centralu/linux-x64', version: null })
      expect(platformPackage(skipped.launcher, skipped.manifest, 'darwin-x64')).toBeNull()
      expect(platformPackage(skipped.launcher, join(skipped.manifest, 'missing'), 'linux-x64')).toBeNull()
    })

    /**
     * The host names this machine's platform package itself (`npmMachine`, `platformPackage`) rather than importing the
     * launcher's `targetFor`: the launcher is a published npm package, not a workspace dependency (os.ts, `installedCopyPath`).
     * This holds the two to one answer for every machine the launcher publishes for, and to none for one it does not.
     */
    it('names the platform package as the launcher does, on every machine it publishes for (#2282 review)', () => {
      const targets = TARGETS as Record<string, { pkg: string }>
      const machines = [...Object.keys(targets).map((m) => m.split('-') as [Platform, string]), ['darwin', 'x64'] as [Platform, string]]
      const { launcher, manifest } = prefix({ lists: Object.values(targets).map((t) => t.pkg) })
      for (const [platform, arch] of machines) {
        const launcherTarget = targetFor(platform, arch) as { pkg: string } | null
        expect(platformPackage(launcher, manifest, npmMachine(platform, arch))?.name ?? null, `${platform}-${arch}`).toBe(launcherTarget?.pkg ?? null)
      }
    })
  })

  it('fails at once when only a warning before the error names ETARGET', async () => {
    const waits: number[] = []
    const stderr = ['npm warn notarget No matching version found for an-optional-dependency@^2.0.0.', 'npm error code EACCES', "npm error EACCES: permission denied, mkdir '/usr/lib/node_modules/centralu'"].join('\n')
    const h = make({
      registry: '9999.0.0',
      run: async () => { throw Object.assign(new Error(failureDetail('npm', stderr) ?? ''), { exitCode: 1, stderr }) },
      now: () => waits.reduce((a, b) => a + b, 0),
      wait: async (ms) => { waits.push(ms) },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(waits).toEqual([])
    expect(h.svc.current().phase).toBe('failed')
  })

  it('fails non-propagation errors immediately without waiting or retrying', async () => {
    const waits: number[] = []
    const h = make({
      registry: '9999.0.0',
      run: async () => { throw new Error('npm error code EACCES') },
      wait: async (ms) => { waits.push(ms) },
    })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect(h.calls).toHaveLength(1)
    expect(waits).toEqual([])
    expect(h.svc.current().phase).toBe('failed')
  })

  /**
   * A periodic check after installation finishes must not erase "please restart."
   *
   * The disk has the new version while the running process is still the old one, so a check six
   * hours later would find the exact version just installed as "new" all over again — telling
   * someone to update when they already have.
   */
  it('a check does not overwrite the state while a restart is pending', async () => {
    const h = make({ registry: '9999.0.0' })
    await h.svc.check(true)
    void h.svc.apply()
    await settle()
    expect((await h.svc.check(true)).phase).toBe('restart_required')
  })

  /**
   * A host waiting to be restarted still hears of a later release (#2130). Seen live: beta.50 installed and waiting, beta.51
   * on npm, and both Check now and the install still said beta.50, since both returned before asking.
   */
  describe('a release past the one waiting to be restarted into (#2130)', () => {
    async function waiting(o: Parameters<typeof make>[0] = {}) {
      const h = make({ registry: '0.1.0-beta.50', ...o })
      await h.svc.check(true)
      if (!o.autoApply) void h.svc.apply()
      await settle()
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50' })
      h.calls.length = 0
      return h
    }

    it('a check reports it, and an install replaces the waiting build with it', async () => {
      const h = await waiting()
      h.offer('0.1.0-beta.51')
      expect(await h.svc.check(true)).toMatchObject({ phase: 'idle', latest: '0.1.0-beta.51', newer: true, error: null })
      expect((await h.svc.apply()).phase).toBe('updating')
      await settle()
      expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@0.1.0-beta.51']])
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.51' })
    })

    it('an install asks the registry itself, with no check before it', async () => {
      const h = await waiting()
      h.offer('0.1.0-beta.51')
      void h.svc.apply()
      await settle()
      expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@0.1.0-beta.51']])
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.51' })
    })

    it('with automatic updates on, a check that finds it installs it by itself', async () => {
      const h = await waiting({ autoApply: true })
      h.offer('0.1.0-beta.51')
      await h.svc.check(true)
      await settle()
      expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@0.1.0-beta.51']])
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.51' })
    })

    it.each([
      ['the same release', '0.1.0-beta.50'],
      ['an older one (a rollback of latest)', '0.1.0-beta.49'],
    ])('%s is never offered nor installed again: "restart to finish" stays', async (_, registry) => {
      const h = await waiting({ autoApply: true })
      h.offer(registry)
      const seen = h.published.length
      expect(await h.svc.check(true)).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50', newer: true })
      // Nor did the check show "Checking…" over it while it asked
      expect(h.published.slice(seen).map((s) => s.phase)).not.toContain('checking')
      expect(await h.svc.apply()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50', newer: true })
      await settle()
      expect(h.calls).toEqual([])
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50' })
    })

    it('a failed install of it stays failed through a check that sees the waiting one again; the next attempt settles it', async () => {
      let fail = false
      const h = await waiting({
        run: async (file) => {
          if (fail && file === 'npm') throw new Error('npm error code EACCES')
        },
      })
      fail = true
      h.offer('0.1.0-beta.51')
      await h.svc.apply()
      await settle()
      expect(h.svc.current()).toMatchObject({ phase: 'failed', latest: '0.1.0-beta.51', error: 'npm error code EACCES' })
      // latest goes back to the waiting release: the failure and its retry stay, nothing is installed
      h.offer('0.1.0-beta.50')
      expect(await h.svc.check(true)).toMatchObject({ phase: 'failed', latest: '0.1.0-beta.51', error: 'npm error code EACCES' })
      expect(h.calls).toHaveLength(1)
      // The next attempt, once 51 is no stale-edge observation any more, finds nothing past the waiting build
      h.elapse(2 * 60 * 60 * 1000)
      expect(await h.svc.apply()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50', error: null })
      await settle()
      expect(h.calls).toHaveLength(1)
    })

    it.each([
      ['with nothing waiting', null],
      ['over a waiting build', '0.1.0-beta.50'],
    ])('an install npm took but whose copy was not replaced stays failed and is retried, copy and all (%s)', async (_, before) => {
      const pending: (() => void)[] = []
      let copyFails = false
      const o = {
        autoApply: true,
        installedCopy: '/Applications/Centralu.app',
        schedule: (fn: () => void) => {
          pending.push(fn)
          return () => {}
        },
        run: async (file: string) => {
          if (copyFails && file === '/host/node') {
            copyFails = false
            throw new Error('the app is busy')
          }
        },
      }
      const h = before ? await waiting(o) : make({ ...o, registry: '0.1.0-beta.50' })
      copyFails = true
      h.offer('0.1.0-beta.51')
      await h.svc.check(true)
      await settle()
      expect(h.svc.current()).toMatchObject({ phase: 'failed', latest: '0.1.0-beta.51', error: expect.stringContaining('npm installed 0.1.0-beta.51') })
      expect(h.calls.map(([f]) => f)).toEqual(['npm', '/host/node'])
      // The backoff's retry runs both steps again and ends waiting on 51
      h.elapse(10 * 60 * 1000)
      pending.shift()?.()
      await settle()
      expect(h.calls.map(([f]) => f)).toEqual(['npm', '/host/node', 'npm', '/host/node'])
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.51', error: null })
    })

    it('a second install while one looks up the registry joins it and says what it installs', async () => {
      const h = await waiting()
      h.offer('0.1.0-beta.51')
      const [first, second] = await Promise.all([h.svc.apply(), h.svc.apply()])
      expect(first).toMatchObject({ phase: 'updating', latest: '0.1.0-beta.51' })
      expect(second).toMatchObject({ phase: 'updating', latest: '0.1.0-beta.51' })
      await settle()
      expect(h.calls.filter(([f]) => f === 'npm')).toHaveLength(1)
    })

    // #2131 review: during the install's lookup the status still names 50, which a check would report as available
    it('a check while an install looks up the registry answers with what it installs', async () => {
      const h = await waiting()
      h.offer('0.1.0-beta.51')
      const [during, installing] = await Promise.all([h.svc.check(true), h.svc.apply(), h.svc.apply()])
      expect(during).toMatchObject({ phase: 'updating', latest: '0.1.0-beta.51' })
      expect(installing).toMatchObject({ phase: 'updating', latest: '0.1.0-beta.51' })
      await settle()
      expect(h.svc.current()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.51' })
      expect(h.calls.filter(([f]) => f === 'npm')).toHaveLength(1)
    })

    it("an install that cannot reach the registry keeps the waiting build's own notice beside why", async () => {
      const local = '0.1.0-beta.50.local.1'
      const h = await waiting({ installedCopy: '/Applications/Centralu.app', installedCopyVersion: () => local })
      const notice = `The local build ${local} at /Applications/Centralu.app is newer than 0.1.0-beta.50 and was kept.`
      expect(h.svc.current().error).toBe(notice)
      h.offer(null)
      h.elapse(2 * 60 * 1000)
      expect(await h.svc.apply()).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50', error: `Could not reach the registry. ${notice}` })
      expect(h.calls).toEqual([])
    })

    it('a check that cannot reach the registry leaves "restart to finish" as it was', async () => {
      const h = await waiting()
      h.offer(null)
      expect(await h.svc.check(true)).toMatchObject({ phase: 'restart_required', latest: '0.1.0-beta.50', error: null })
    })
  })

  /**
   * "Apply updates automatically when idle" (#352): off when the host passes no stored switch (the host's stored default is
   * on since 2026-10-20, update-switches.test.ts), and with it on a newer version
   * found by any check is installed without a click. Applying it stays the window's, once idle.
   */
  describe('automatic apply', () => {
    it('is off by default, and a newer version found is only reported', async () => {
      const h = make({ registry: '9999.0.0' })
      expect(h.svc.current().autoApply).toBe(false)
      await h.svc.check(true)
      await settle()
      expect(h.calls).toEqual([])
      expect(h.svc.current().phase).toBe('idle')
    })

    it('installs a newer version as soon as a check finds it', async () => {
      const h = make({ registry: '9999.0.0', autoApply: true })
      expect((await h.svc.check(true)).phase).toBe('updating')
      await settle()
      expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.0']])
      expect(h.svc.current().phase).toBe('restart_required')
    })

    // #1501 review: a stored "on" in the real data folder ran npm i -g under `pnpm host`, whose version is the placeholder
    it.each([
      ['a host from source', { build: 'dev' }],
      ['an unstamped build (a source tree, a remote dev build)', { current: '0.0.0-dev' }],
      ['the build as this source tree carries it', { current: null }],
    ])('never installs by itself on %s, and still shows the release, which a click installs', async (_, o) => {
      const failures: number[] = []
      const h = make({ registry: '9999.0.0', autoApply: true, ...o, schedule: (fn) => { failures.push(1); fn(); return () => {} } })
      expect(await h.svc.check(true)).toMatchObject({ phase: 'idle', newer: true, latest: '9999.0.0', autoApply: true })
      expect(h.svc.setAutoApply(true).phase).toBe('idle')
      await settle()
      expect(h.calls).toEqual([])
      expect(failures).toEqual([])
      expect((await h.svc.apply()).phase).not.toBe('idle')
      await settle()
      expect(h.calls[0]).toEqual(['npm', ['i', '-g', '--prefer-online', 'centralu@9999.0.0']])
    })

    it('does nothing when the registry has nothing newer', async () => {
      const h = make({ registry: '0.0.1', autoApply: true })
      await h.svc.check(true)
      await settle()
      expect(h.calls).toEqual([])
    })

    it('turning it on installs what is already known, and is saved', async () => {
      const h = make({ registry: '9999.0.0' })
      await h.svc.check(true)
      expect(h.svc.setAutoApply(true).phase).toBe('updating')
      expect(h.saved).toEqual([true])
      await settle()
      expect(h.svc.current()).toMatchObject({ autoApply: true, phase: 'restart_required' })
    })

    it('does not install twice: a check after the install leaves the restart pending', async () => {
      const h = make({ registry: '9999.0.0', autoApply: true })
      await h.svc.check(true)
      await settle()
      await h.svc.check(true)
      await settle()
      expect(h.calls.filter(([f]) => f === 'npm')).toHaveLength(1)
      expect(h.svc.current().phase).toBe('restart_required')
    })

    it('turning it off saves that and installs nothing', async () => {
      const h = make({ registry: '9999.0.0', autoApply: true })
      h.svc.setAutoApply(false)
      expect(h.saved).toEqual([false])
      await h.svc.check(true)
      await settle()
      expect(h.calls).toEqual([])
    })

    /**
     * One failed install must not switch automatic installs off for the host's life (#645). Since
     * checks stopped erasing a failure (#636), "retry at the next check" retried nothing; now a
     * failure is tried again on a backoff, and the error stays on the line until the next attempt.
     */
    describe('after a failed install (#645)', () => {
      function timers() {
        const pending: { fn: () => void; ms: number }[] = []
        return {
          pending,
          schedule: (fn: () => void, ms: number) => {
            const t = { fn, ms }
            pending.push(t)
            return () => {
              const i = pending.indexOf(t)
              if (i >= 0) pending.splice(i, 1)
            }
          },
        }
      }

      it('retries on a backoff — 10 min, 1 h, then every 6 h — and keeps the error until the next attempt starts', async () => {
        let fails = true
        const t = timers()
        const h = make({ registry: '9999.0.1', autoApply: true, schedule: t.schedule, run: async () => {
          if (fails) throw new Error('EACCES: install denied')
        } })
        await h.svc.check(true)
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        expect(h.calls).toHaveLength(1)
        expect(t.pending.map((p) => p.ms)).toEqual([600_000])
        // A check that lands before the delay does not start another npm, and the failure stays visible
        h.elapse(300_000)
        await h.svc.check(true)
        await settle()
        expect(h.calls).toHaveLength(1)
        expect(h.svc.current()).toMatchObject({ phase: 'failed', error: 'EACCES: install denied' })
        for (const next of [3600_000, 6 * 3600_000, 6 * 3600_000]) {
          const due = t.pending.shift()!
          h.elapse(due.ms)
          due.fn()
          await vi.waitFor(() => expect(t.pending).toHaveLength(1))
          expect(h.svc.current()).toMatchObject({ phase: 'failed', error: 'EACCES: install denied' })
          expect(t.pending[0]?.ms).toBe(next)
        }
        expect(h.calls).toHaveLength(4)
        // Each attempt is announced as an install, with the earlier failure cleared for its duration
        expect(h.published.filter((p) => p.phase === 'updating').every((p) => p.error === null)).toBe(true)
        fails = false
        const due = t.pending.shift()!
        h.elapse(due.ms)
        due.fn()
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
        expect(h.calls).toHaveLength(5)
        expect(h.svc.current().error).toBeNull()
        expect(t.pending).toEqual([])
      })

      it('a check after the delay retries too, and a release that is not the one that failed is tried at once', async () => {
        let fails = true
        const h = make({ registry: '9999.0.1', autoApply: true, run: async () => {
          if (fails) throw new Error('ENOTFOUND registry.npmjs.org')
        } })
        await h.svc.check(true)
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        h.elapse(600_000)
        await h.svc.check(true)
        await vi.waitFor(() => expect(h.calls).toHaveLength(2))
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        // The second failure of 9999.0.1 waits an hour; 9999.0.2 has not failed yet
        h.offer('9999.0.2')
        await h.svc.check(true)
        await vi.waitFor(() => expect(h.calls).toHaveLength(3))
        expect(h.calls[2]?.[1]).toContain('centralu@9999.0.2')
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        fails = false
        await h.svc.check(true)
        await settle()
        expect(h.calls).toHaveLength(3)
      })

      it('a release past the one that failed is offered, not reported as that failure (#2282)', async () => {
        const h = make({ registry: '9999.0.1', run: async () => { throw new Error('EACCES: install denied') } })
        await h.svc.check(true)
        await h.svc.apply()
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        // The release that failed, seen again, keeps its failure
        await h.svc.check(true)
        expect(h.svc.current()).toMatchObject({ phase: 'failed', error: 'EACCES: install denied', latest: '9999.0.1' })
        h.offer('9999.0.2')
        await h.svc.check(true)
        expect(h.svc.current()).toMatchObject({ phase: 'idle', error: null, latest: '9999.0.2', newer: true })
        // Without automatic apply, nothing installs by itself
        await settle()
        expect(h.calls).toHaveLength(1)
      })

      it('turning automatic apply off cancels the retry, on schedules it, and shutdown cancels it', async () => {
        const t = timers()
        const h = make({ registry: '9999.0.1', schedule: t.schedule, run: async () => {
          throw new Error('EACCES')
        } })
        await h.svc.check(true)
        await h.svc.apply()
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        // A failure without the setting is left for the person (#636)
        expect(t.pending).toEqual([])
        h.elapse(100_000)
        h.svc.setAutoApply(true)
        expect(t.pending.map((p) => p.ms)).toEqual([500_000])
        h.svc.setAutoApply(false)
        expect(t.pending).toEqual([])
        h.svc.setAutoApply(true)
        expect(t.pending.map((p) => p.ms)).toEqual([500_000])
        h.svc.stop()
        expect(t.pending).toEqual([])
        t.schedule(() => {}, 0)
        h.svc.setAutoApply(false)
        h.svc.setAutoApply(true)
        expect(h.calls).toHaveLength(1)
      })

      it('a retry that fires during a manual install does not start a second one', async () => {
        let fails = true
        const npm = deferred<void>()
        const t = timers()
        const h = make({ registry: '9999.0.1', autoApply: true, schedule: t.schedule, run: async () => {
          if (fails) throw new Error('EACCES')
          await npm.promise
        } })
        await h.svc.check(true)
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('failed'))
        fails = false
        const due = t.pending[0]!
        await h.svc.apply()
        // The click is the attempt: the pending retry went with it
        expect(t.pending).toEqual([])
        due.fn()
        await settle()
        expect(h.calls).toHaveLength(2)
        npm.resolve()
        await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
        expect(h.calls).toHaveLength(2)
      })
    })
  })
})

/** Node's own `npm.cmd`, as Node 24.21's Windows installer writes it (read 2026-10-08) */
const NODE_NPM_CMD = [
  ":: Created by npm, please don't edit manually.",
  '@ECHO OFF',
  '',
  'SETLOCAL',
  '',
  'SET "NODE_EXE=%~dp0\\node.exe"',
  'IF NOT EXIST "%NODE_EXE%" (',
  '  SET "NODE_EXE=node"',
  ')',
  '',
  'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
  'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
  `FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (`,
  '  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
  ')',
  'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
  '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
  ')',
  '',
  '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
  '',
].join('\r\n')

/** npm's cmd-shim for the launcher, as `npm i -g centralu` wrote it (Windows 11, 2026-10-08) */
const CENTRALU_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\centralu\\bin\\centralu.mjs" %*',
  '',
].join('\r\n')

/**
 * Windows (#14), where the in-app update failed with "spawn npm ENOENT" up to 0.1.0-beta.12:
 * `npm` and `centralu` are batch files there, which `execFile` without a shell cannot start, and
 * the copy `centralu install` makes was never looked for, so it was never refreshed.
 */
// #1501 re-check: a dev hub, or one at the placeholder, never updates its linked machines by itself
describe('the hub updating its linked machines (hubUpdatesMachines)', () => {
  it('follows only from a build that may install by itself, with automatic updates on and no swap under way', () => {
    const on = { build: 'abc1234', current: '0.2.0-beta.4', autoApply: true, draining: false }
    expect(hubUpdatesMachines(on)).toBe(true)
    expect(hubUpdatesMachines({ ...on, build: 'dev' })).toBe(false)
    expect(hubUpdatesMachines({ ...on, current: '0.0.0-dev' })).toBe(false)
    expect(hubUpdatesMachines({ ...on, autoApply: false })).toBe(false)
    expect(hubUpdatesMachines({ ...on, draining: true })).toBe(false)
    const host = readFileSync(new URL('./host-runtime.ts', import.meta.url), 'utf8')
    expect(host).toContain('machinesFollow: () => hubUpdatesMachines({ build, current: APP_VERSION, autoApply: autoApply.read(), draining: deps.drain.draining }),')
    const assembly = readFileSync(new URL('../assembly.ts', import.meta.url), 'utf8')
    expect(assembly).toContain('autoUpdate: () => hostUpdates.machinesFollow(),')
  })
})

describe('updating on Windows', () => {
  const nodeDir = 'C:\\Program Files\\nodejs'
  const npmDir = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\npm'
  const npmCli = `${nodeDir}\\node_modules\\npm\\bin\\npm-cli.js`
  const launcher = `${npmDir}\\node_modules\\centralu\\bin\\centralu.mjs`
  const NODE = `${nodeDir}\\node.exe`
  const files: Record<string, string> = {
    [`${nodeDir}\\npm.cmd`]: NODE_NPM_CMD,
    [npmCli]: '',
    [`${npmDir}\\centralu.cmd`]: CENTRALU_SHIM,
    [launcher]: '',
  }
  const env = { Path: `C:\\WINDOWS\\system32;${nodeDir}\\;${npmDir}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
  const resolve = (file: string) =>
    resolveCommand(file, env, {
      platform: 'win32',
      read: (p) => files[p] ?? '',
      exists: (p) => p in files,
      node: NODE,
      runJs: () => null,
    })

  it('npm runs as Node and npm-cli.js, never as a bare name or a .cmd', () => {
    expect(commandFor('npm', ['i', '-g', 'centralu@0.1.0-beta.13'], resolve)).toEqual({
      file: NODE,
      args: [npmCli, 'i', '-g', 'centralu@0.1.0-beta.13'],
    })
  })

  it('centralu install runs the launcher npm just installed, through Node', () => {
    expect(commandFor('centralu', ['install'], resolve)).toEqual({ file: NODE, args: [launcher, 'install'] })
  })

  it('the installed copy is the one in %LOCALAPPDATA%\\Programs', () => {
    const home = 'C:\\Users\\Jane Doe'
    const expected = win32.join(home, 'AppData', 'Local', 'Programs', 'Centralu')
    expect(installedCopyPath('win32', { LOCALAPPDATA: `${home}\\AppData\\Local` }, home)).toBe(expected)
    // The launcher's own fallback when LOCALAPPDATA is not set
    expect(installedCopyPath('win32', {}, home)).toBe(expected)
  })

  it("is the path the launcher's install writes and its update refreshes, on every platform", () => {
    const cases: [NodeJS.Platform, Record<string, string>, string][] = [
      ['win32', { LOCALAPPDATA: 'D:\\Profiles\\jane\\Local' }, 'C:\\Users\\jane'],
      ['darwin', {}, '/Users/jane'],
      ['linux', {}, '/home/jane'],
    ]
    for (const [platform, e, home] of cases) {
      expect(installedCopyPath(platform, e, home)).toBe((installedPaths(platform, e, home) as string[])[0])
    }
  })
})

describe('what a failed command says', () => {
  it('npm: its last line, not the pointer to its log', () => {
    const stderr = [
      'npm error code EACCES',
      "npm error EACCES: permission denied, mkdir '/usr/lib/node_modules/centralu'",
      'npm error A complete log of this run can be found in: C:\\Users\\me\\AppData\\Local\\npm-cache\\_logs\\x.log',
      '',
    ].join('\r\n')
    expect(failureDetail('npm', stderr)).toBe("npm error EACCES: permission denied, mkdir '/usr/lib/node_modules/centralu'")
  })

  it('the launcher: its first line, which says why, not the advice meant for a terminal', () => {
    const stderr =
      'Windows would not replace C:\\x — Centralu is probably still running.\nQuit it (close the window and choose Quit), then run the command again.\n'
    expect(failureDetail('centralu', stderr)).toBe('Windows would not replace C:\\x — Centralu is probably still running.')
  })
})

/**
 * The real thing, on the Windows CI job: Node's own `npm.cmd` and npm's `centralu.cmd` on disk,
 * started by `runCommand` with nothing but PATH to go on. Before the fix this failed as the app
 * did, "spawn npm ENOENT".
 */
describe.runIf(process.platform === 'win32')('runCommand with real batch files (Windows)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'centralu-update-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const nodeDir = join(dir, 'nodejs')
  const prefix = join(dir, 'prefix')
  const argsFile = (name: string) => join(dir, `${name}.args.json`)
  const recorder = (name: string) =>
    `require('node:fs').writeFileSync(${JSON.stringify(argsFile(name))}, JSON.stringify(process.argv.slice(2)))\n`
  mkdirSync(join(nodeDir, 'node_modules', 'npm', 'bin'), { recursive: true })
  mkdirSync(join(prefix, 'node_modules', 'centralu', 'bin'), { recursive: true })
  writeFileSync(join(nodeDir, 'npm.cmd'), NODE_NPM_CMD)
  writeFileSync(join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), recorder('npm'))
  writeFileSync(join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-prefix.js'), `console.log(${JSON.stringify(prefix)})\n`)
  writeFileSync(join(prefix, 'centralu.cmd'), CENTRALU_SHIM)
  // The launcher is an ES module; createRequire keeps the recorder one line
  writeFileSync(
    join(prefix, 'node_modules', 'centralu', 'bin', 'centralu.mjs'),
    `import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\n${recorder('centralu')}`,
  )
  const systemDir = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const env = { ...process.env, PATH: [systemDir, nodeDir, prefix].join(';') }
  const resolve = (file: string) => resolveCommand(file, env)

  it('npm i -g reaches npm-cli.js with its arguments as given', async () => {
    await runCommand('npm', ['i', '-g', 'centralu@0.1.0-beta.13'], resolve)
    expect(JSON.parse(readFileSync(argsFile('npm'), 'utf8'))).toEqual(['i', '-g', 'centralu@0.1.0-beta.13'])
  })

  it('centralu install reaches the launcher', async () => {
    await runCommand('centralu', ['install'], resolve)
    expect(JSON.parse(readFileSync(argsFile('centralu'), 'utf8'))).toEqual(['install'])
  })
})

describe('the installed copy follows a host a hub installed (#1736)', () => {
  it('replaces an older copy: npm pinned to this host\'s version, then the npm launcher\'s install by its path', async () => {
    const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19' })
    await h.svc.followHost()
    expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${RELEASE}`]], ['/host/node', [LAUNCHER, 'install']]])
    // Nobody sees it
    expect(h.published).toEqual([])
    expect(h.svc.current().phase).toBe('idle')
  })

  it('replaces a copy whose version cannot be read or is malformed', async () => {
    for (const v of [null, 'garbage', '$(VERSION)']) {
      const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => v })
      await h.svc.followHost()
      expect(h.calls.map(([f]) => f), String(v)).toEqual(['npm', '/host/node'])
    }
  })

  it('never takes the global npm package down: one at or above this host only runs its install', async () => {
    for (const version of ['0.1.0-beta.21', RELEASE]) {
      const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', globalPackage: async () => ({ launcher: LAUNCHER, version, platform: null }) })
      await h.svc.followHost()
      expect(h.calls, version).toEqual([INSTALL])
    }
    const older = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', globalPackage: async () => ({ launcher: LAUNCHER, version: '0.1.0-beta.19', platform: null }) })
    await older.svc.followHost()
    expect(older.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${RELEASE}`]], INSTALL])
  })

  it('installs a global package npm left without its platform package again, at its own version (#2282 review)', async () => {
    for (const was of [null, '0.1.0-beta.19']) {
      let platform: string | null = was
      const h = make({
        installedCopy: '/Programs/Centralu',
        installedCopyVersion: () => '0.1.0-beta.19',
        run: async (file, args) => {
          if (file === 'npm') platform = args.at(-1)?.replace(/^centralu@/, '') ?? null
        },
        globalPackage: async () => ({ launcher: LAUNCHER, version: '0.1.0-beta.21', platform: { name: '@centralu/linux-x64', version: platform } }),
      })
      await h.svc.followHost()
      expect(h.calls, String(was)).toEqual([['npm', ['i', '-g', '--prefer-online', 'centralu@0.1.0-beta.21']], INSTALL])
    }
    // One whose platform package is there runs only its install, as before
    const whole = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', globalPackage: async () => ({ launcher: LAUNCHER, version: '0.1.0-beta.21', platform: { name: '@centralu/linux-x64', version: '0.1.0-beta.21' } }) })
    await whole.svc.followHost()
    expect(whole.calls).toEqual([INSTALL])
  })

  it('logs the exit code and the first line naming the error, not npm\'s last line', () => {
    const stderr = 'npm error code ENOTFOUND\nnpm error syscall getaddrinfo\nnpm error network request failed\nnpm error \'proxy\' config is set properly.  See: \'npm help config\''
    expect(failureLine(Object.assign(new Error('last line'), { exitCode: 1, stderr }))).toBe('exit 1: npm error code ENOTFOUND')
    expect(failureLine(new Error('spawn npm ENOENT'))).toBe('spawn npm ENOENT')
  })

  it('counts a Linux menu entry whose AppImage is gone as no copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-menu-entry-'))
    try {
      const entry = join(dir, 'centralu.desktop')
      const app = join(dir, 'Centralu.AppImage')
      writeFileSync(entry, `[Desktop Entry]\nExec="${app}" %U\n`)
      expect(existingCopy(entry, 'linux')).toBeNull()
      writeFileSync(app, '')
      expect(existingCopy(entry, 'linux')).toBe(entry)
      expect(existingCopy(join(dir, 'missing.desktop'), 'linux')).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a copy of this version, a newer one after a rollback, a newer local build, and no copy at all', async () => {
    for (const v of [RELEASE, '0.1.0-beta.21', `${RELEASE}.local.1`]) {
      const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => v })
      await h.svc.followHost()
      expect(h.calls, v).toEqual([])
    }
    const none = make({ installedCopy: null, installedCopyVersion: () => '0.1.0-beta.1' })
    await none.svc.followHost()
    expect(none.calls).toEqual([])
  })

  it('only logs a failure, and starts nothing more: the next host start tries again', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const h = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', run: async () => { throw new Error('EACCES') } })
      await h.svc.followHost()
      expect(h.calls).toHaveLength(1)
      expect(h.published).toEqual([])
      expect(log.mock.calls.join(' ')).toMatch(/could not bring the installed copy.*EACCES/)
      const none = make({ installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', globalPackage: async () => null })
      await none.svc.followHost()
      expect(none.calls.map(([f]) => f)).toEqual(['npm'])
    } finally {
      log.mockRestore()
    }
  })

  it('never runs beside another: a second call joins it, and an install from the app waits for it', async () => {
    const npm = deferred<void>()
    const h = make({
      registry: '0.1.0-beta.22',
      installedCopy: '/Programs/Centralu',
      installedCopyVersion: () => '0.1.0-beta.19',
      run: (file, args) => (file === 'npm' && args.includes(`centralu@${RELEASE}`) ? npm.promise : Promise.resolve()),
    })
    const first = h.svc.followHost()
    const second = h.svc.followHost()
    void h.svc.apply()
    await new Promise((r) => setTimeout(r, 20))
    // The install from the app has not even looked yet
    expect(h.fetches).toBe(0)
    expect(h.calls).toEqual([['npm', ['i', '-g', '--prefer-online', `centralu@${RELEASE}`]]])
    npm.resolve()
    await Promise.all([first, second])
    await vi.waitFor(() => expect(h.svc.current().phase).toBe('restart_required'))
    expect(h.calls.map(([f, a]) => `${f} ${a.at(-1)}`)).toEqual([`npm centralu@${RELEASE}`, '/host/node install', 'npm centralu@0.1.0-beta.22', '/host/node install'])
  })

  it('does not start beside an install from the app', async () => {
    const npm = deferred<void>()
    const h = make({ registry: '0.1.0-beta.22', installedCopy: '/Programs/Centralu', installedCopyVersion: () => '0.1.0-beta.19', run: () => npm.promise })
    void h.svc.apply()
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    await h.svc.followHost()
    expect(h.calls).toHaveLength(1)
    npm.resolve()
  })
})
