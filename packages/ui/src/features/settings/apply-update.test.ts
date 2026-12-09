import { describe, expect, it } from 'vitest'
import { applyOffer, installedUpdate, type UpdateStatus } from '@cc/protocol'
import { applyWords, autoApplyDecision, updateStateText, type AutoApplyInput } from './apply-update.js'

/** Applying an installed update (#352): when the automatic mode relaunches, and how the update line words it */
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
/** The shell's answer when the bundle on disk is the installed build: ready, and the version its Info.plist names */
const ready = { ready: true, version: '0.1.0-beta.11' }

describe('an external install on the line', () => {
  it('applies by itself into a newer build on disk, with the automatic consent the host kept', () => {
    const disk = { ready: true, version: '0.1.0-beta.12' }
    const update = installedUpdate(installed, OLD_WINDOW, disk)!
    expect(autoApplyDecision({ update, windowVersion: OLD_WINDOW, relaunch: disk, busy: false, typing: false, tried: false })).toEqual({ apply: true })
  })

  // #2130: the host found a release past the build waiting on disk; the line offers it, not the waiting one
  it('says the release past the build on disk, and how to finish an install that did half', () => {
    const disk = { ready: true, version: '0.1.0-beta.11' }
    const past: UpdateStatus = { ...installed, phase: 'idle', latest: '0.1.0-beta.12' }
    expect(updateStateText(installedUpdate(past, OLD_WINDOW, disk), null)).toBe('0.1.0-beta.12 is available')
    // #2131: npm took it and the copy was not replaced; the line says how to finish it
    const half = 'npm installed 0.1.0-beta.12, but the copy at /Applications/Centralu.app was not replaced (busy). Quit Centralu, then run "centralu install" in a terminal.'
    const line = installedUpdate({ ...past, phase: 'failed', error: half }, OLD_WINDOW, disk)!
    expect(updateStateText(line, applyOffer(line, OLD_WINDOW, disk))).toBe(`Installed 0.1.0-beta.11. Apply it to relaunch into it. ${half}`)
  })
})

describe('autoApplyDecision', () => {
  const idle: AutoApplyInput = { update: installed, windowVersion: OLD_WINDOW, relaunch: ready, busy: false, typing: false, tried: false }

  it('relaunches once installed, idle, and nobody typing', () => {
    expect(autoApplyDecision(idle)).toEqual({ apply: true })
  })

  it('never applies with the setting off', () => {
    expect(autoApplyDecision({ ...idle, update: { ...installed, autoApply: false } }).apply).toBe(false)
  })

  it('waits for the install to finish', () => {
    expect(autoApplyDecision({ ...idle, update: { ...installed, phase: 'updating' } }).apply).toBe(false)
  })

  /** A session working, an approval or a question waiting, a terminal or a command: never then */
  it('never applies while anything is running, and unknown counts as running', () => {
    expect(autoApplyDecision({ ...idle, busy: true })).toEqual({ apply: false, waitingFor: 'something is running' })
    expect(autoApplyDecision({ ...idle, busy: null })).toEqual({ apply: false, waitingFor: 'something is running' })
  })

  // #1895: without a keeper nothing reports busy, so the line must not say it waits for something that never comes
  it('does not apply by itself, nor say it waits, where the relaunch stops the host', () => {
    expect(autoApplyDecision({ ...idle, relaunch: { ...ready, restartsHost: true }, busy: null })).toEqual({ apply: false })
    expect(autoApplyDecision({ ...idle, relaunch: { ...ready, restartsHost: true } })).toEqual({ apply: false })
  })

  // #1895 step 3: a keeper that holds no agents still reports busy, so the automatic mode keeps waiting for idle there
  it('still applies by itself when idle where a keeper reports busy, though the update stops the host', () => {
    const keeper = { ...ready, restartsHost: true, idleReported: true }
    expect(autoApplyDecision({ ...idle, relaunch: keeper })).toEqual({ apply: true })
    expect(autoApplyDecision({ ...idle, relaunch: keeper, busy: true })).toEqual({ apply: false, waitingFor: 'something is running' })
  })

  it('never relaunches under someone typing', () => {
    expect(autoApplyDecision({ ...idle, typing: true })).toEqual({ apply: false, waitingFor: 'you are typing' })
  })

  it('does not loop: not from the relaunched window, not twice from one window, not where a relaunch changes nothing', () => {
    expect(autoApplyDecision({ ...idle, windowVersion: '0.1.0-beta.11' }).apply).toBe(false)
    expect(autoApplyDecision({ ...idle, tried: true }).apply).toBe(false)
    expect(autoApplyDecision({ ...idle, relaunch: { ready: false } }).apply).toBe(false)
    expect(autoApplyDecision({ ...idle, relaunch: undefined }).apply).toBe(false)
  })
})

/**
 * The update line (#43). The order of its checks is the rule (#42), so every case below is a
 * state that also satisfies every later check: each one fails if its check moves after a later one.
 */
describe('updateStateText', () => {
  /** Every later check is true at once: a newer version, a known latest, and a recorded error */
  const everything: UpdateStatus = { ...installed, phase: 'idle', error: 'registry unreachable' }

  it('says nothing was checked before the host has answered', () => {
    expect(updateStateText(null, null)).toBe('Not checked yet')
  })

  it('says a check is running, not what the last one found', () => {
    expect(updateStateText({ ...everything, phase: 'checking' }, null)).toBe('Checking…')
  })

  it('says an install is running, not what the last check found', () => {
    expect(updateStateText({ ...everything, phase: 'updating', error: null }, null)).toBe('Installing 0.1.0-beta.11…')
  })

  it('says an installed version waits for the window, worded by what the window can do', () => {
    const u: UpdateStatus = { ...everything, phase: 'restart_required', error: null }
    expect(updateStateText(u, { kind: 'current' })).toBe('This window runs 0.1.0-beta.11. The agent host switches to it from the bar above.')
    expect(updateStateText(u, { kind: 'apply' })).toBe('Installed 0.1.0-beta.11. Apply it to relaunch into it.')
    expect(updateStateText(u, { kind: 'restart' })).toBe('Installed 0.1.0-beta.11. Restart Centralu to use it.')
  })

  it('keeps the fallback notice visible while installing and after it finishes (#635)', () => {
    const error = 'Could not refresh latest; using previously checked 0.1.0-beta.11.'
    expect(installedUpdate({ ...installed, error }, OLD_WINDOW, { ready: true, version: installed.latest! })?.error).toBe(error)
    for (const phase of ['updating', 'restart_required'] as const) {
      for (const kind of ['apply', 'restart', 'current'] as const) {
        expect(updateStateText({ ...installed, phase, error }, { kind })).toContain(error)
      }
    }
  })

  it('says a failed update, not that the version it failed on is available', () => {
    expect(updateStateText({ ...everything, phase: 'failed', error: 'npm exited 1' }, null)).toBe('Update failed: npm exited 1')
  })

  it('says a newer version is available even when an error is recorded', () => {
    expect(updateStateText(everything, null)).toBe('0.1.0-beta.11 is available')
  })

  /** A brief network drop read back as "up to date" is exactly how #42 stayed hidden */
  it('says a check error, never "up to date", when a latest version is known from before', () => {
    expect(updateStateText({ ...everything, newer: false }, null)).toBe('registry unreachable')
  })

  it('says up to date once a check found no newer version and no error', () => {
    expect(updateStateText({ ...everything, newer: false, error: null }, null)).toBe('Up to date')
  })

  it('says nothing was checked while no check has succeeded or failed', () => {
    expect(updateStateText({ ...everything, newer: false, error: null, latest: null }, null)).toBe('Not checked yet')
  })
})

/** #1895 step 3: what Settings says applying costs, and whether it applies by itself, follows what the update does */
describe('applyWords', () => {
  const keepsGoing = /keep (going|running)/

  it('says running turns go on, never that agents keep going through the update', () => {
    for (const r of [{ ...ready, restartsHost: true }, { ...ready, restartsHost: true, idleReported: true }]) {
      const w = applyWords(r)
      expect(w.applying).toMatch(/running turns go on once the agent host is back/)
      expect(`${w.applying} ${w.more}`).not.toMatch(keepsGoing)
    }
  })

  /**
   * #1895 step 3: an absent `restartsHost` does not mean "the keeper holds them". On Windows and Linux (whose
   * check is empty), in a browser, in a window before its first check and in one not attached to a keeper, agents do not
   * keep going and the update does not apply by itself once idle, so the words promise neither
   */
  it('promises nothing it cannot tell: no keep-going and no applying by itself without a signal', () => {
    const unknown = [undefined, null, { ready: false }, { ready: false, reason: 'not attached to the background keeper' }, { ...ready }]
    for (const r of unknown) {
      const w = applyWords(r)
      expect(`${w.applying} ${w.hint} ${w.more}`, JSON.stringify(r)).not.toMatch(keepsGoing)
      expect(`${w.hint} ${w.more}`, JSON.stringify(r)).not.toMatch(/applies a newer version|once nothing is busy|applied once/)
      expect(w.applying).toMatch(/Restarting Centralu applies it/)
    }
  })

  it('promises applying by itself only where something reports idle', () => {
    expect(applyWords({ ...ready, restartsHost: true, idleReported: true }).hint).toMatch(/applies a newer version once nothing is busy/)
    const direct = applyWords({ ...ready, restartsHost: true })
    expect(direct.hint).not.toMatch(/applies/)
    expect(direct.more).toMatch(/when you press Update/)
  })
})
