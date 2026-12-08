import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NOTIFY_POLICY, DEFAULT_UI_PREFERENCES, agentDepthOf, nudgeShares, type UiPreferencesPatch } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'

/*
 * The screen preferences row is read and written by more than one build: an older host during a
 * swap, an older release after a person goes back (#384). Each test writes the row as another
 * build would have, then goes through this build's reader and writer.
 */
const KEY = 'ui_preferences'

function setup(stored?: string) {
  const store = new Store()
  if (stored !== undefined) store.settings.setAppSetting(KEY, stored)
  const events: string[] = []
  const mgr = testHost(store, new Map(), (e) => events.push(e.type))
  const row = () => JSON.parse(store.settings.appSetting(KEY) ?? 'null') as Record<string, unknown>
  return { mgr, row, events, store }
}

afterEach(() => vi.restoreAllMocks())

describe('screen preferences across builds', () => {
  it('an older record (fields missing) reads with the defaults for what it lacks', () => {
    const { mgr } = setup(JSON.stringify({ sendWithModifierEnter: true }))
    // The notification switches are carried into the record on the first read (#1306): from the defaults, with no snapshot
    expect(mgr.preferences.store.uiPreferences()).toEqual({ ...DEFAULT_UI_PREFERENCES, sendWithModifierEnter: true, notifyPolicy: DEFAULT_NOTIFY_POLICY })
  })

  it('a newer record keeps what this build does not know through a change made here', () => {
    const { mgr, row } = setup(JSON.stringify({ textSize: 1, themeMode: 'sepia-of-the-future', laterField: { a: 1 } }))
    // This build cannot read the theme mode, so it shows its default
    expect(mgr.preferences.store.uiPreferences().themeMode).toBe(DEFAULT_UI_PREFERENCES.themeMode)
    const out = mgr.preferences.store.setUiPreferences({ sendWithModifierEnter: true }).saved
    expect(out.sendWithModifierEnter).toBe(true)
    // ...but writing a different field leaves the newer build's choices where they were
    expect(row()).toEqual({ textSize: 1, themeMode: 'sepia-of-the-future', laterField: { a: 1 }, sendWithModifierEnter: true, notifyPolicy: DEFAULT_NOTIFY_POLICY })
  })

  it('the agent depth survives a restart; a record from before it, or with a value out of range, reads as 1 (#867)', () => {
    const store = new Store()
    store.settings.setAppSetting(KEY, JSON.stringify({ sendWithModifierEnter: true }))
    expect(agentDepthOf(testHost(store, new Map(), () => {}).preferences.store.uiPreferences())).toBe(1)
    testHost(store, new Map(), () => {}).preferences.store.setUiPreferences({ agentDepth: 3 })
    // A new manager over the same database: what a restarted host reads
    expect(testHost(store, new Map(), () => {}).preferences.store.uiPreferences()).toMatchObject({ agentDepth: 3, sendWithModifierEnter: true })
    for (const bad of [0, 4, 2.5, '2', null]) {
      store.settings.setAppSetting(KEY, JSON.stringify({ agentDepth: bad }))
      expect(agentDepthOf(testHost(store, new Map(), () => {}).preferences.store.uiPreferences())).toBe(1)
    }
  })

  it("the auto-compact setting (#1376) reads as on at 65% for an older record, merges field by field, and an older build's write keeps it", () => {
    const { mgr, row } = setup(JSON.stringify({ textSize: 1 }))
    // Not in the record until chosen: an older record reads as the default through autoCompactOf, and nothing is written for it
    expect(mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 } }).saved.autoCompact).toEqual({ controlled: true, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })
    // One field at a time: the share stays when the control is turned off
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { controlled: false } }).saved.autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })
    // The record keeps the two fields every build knows; the resting share is beside it, not inside (#1451)
    expect(row().autoCompact).toEqual({ controlled: false, share: 0.5 })
    expect(row().autoCompactIdleShare).toBeUndefined()
    // An older build writing another field keeps what it does not know (#384)
    mgr.preferences.store.setUiPreferences({ sendWithModifierEnter: true })
    expect(row().autoCompact).toEqual({ controlled: false, share: 0.5 })
  })

  it('a person who chose only the share keeps it, and what they never chose reads the current default (the defaults moved to 65%, 40%, 45%)', () => {
    // The record an earlier build wrote for someone who moved only the share: the other fields were never stored
    const { mgr } = setup(JSON.stringify({ autoCompact: { controlled: true, share: 0.6 } }))
    expect(mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.6, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
    // Beside the record, a chosen resting share and first reminder stay as chosen
    const chosen = setup(JSON.stringify({ autoCompact: { controlled: true, share: 0.6 }, autoCompactIdleShare: 0.3, autoCompactNudgeFirst: 0.3 }))
    expect(chosen.mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.6, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null })
  })

  it('the resting share (#1451) is stored beside the auto-compact record, so an older build saving autoCompact cannot erase it', () => {
    const { mgr, store, row } = setup(JSON.stringify({ textSize: 1 }))
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { idleShare: 0.45, nudge: true, nudgeFirst: 0.3, nudgeSecond: null } }).saved.autoCompact).toEqual({ controlled: true, share: 0.65, idleShare: 0.45, nudge: true, nudgeFirst: 0.3, nudgeSecond: null })
    expect(row().autoCompactIdleShare).toBe(0.45)
    expect(row().autoCompact).toBeUndefined()
    expect(mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.65, idleShare: 0.45, nudge: true, nudgeFirst: 0.3, nudgeSecond: null })
    // The previous build's save: its merge knows two fields and writes the record back over what it did not read
    const older = { ...row(), autoCompact: { controlled: true, share: 0.7 } }
    store.settings.setAppSetting(KEY, JSON.stringify(older))
    expect(mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.7, idleShare: 0.45, nudge: true, nudgeFirst: 0.3, nudgeSecond: null })
    // And this build writing the other fields leaves it
    mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 } })
    expect(row().autoCompactIdleShare).toBe(0.45)
  })

  it('the notices’ settings (#1492) are stored beside the record too, and an older build’s save of autoCompact cannot erase them', () => {
    const { mgr, store, row } = setup(JSON.stringify({ textSize: 1 }))
    const set = mgr.preferences.store.setUiPreferences({ autoCompact: { nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.5 } }).saved.autoCompact
    expect(set).toEqual({ controlled: true, share: 0.65, idleShare: 0.4, nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.5 })
    // Nothing of them inside the record an older build rewrites; each has its own field of the row
    expect(row().autoCompact).toBeUndefined()
    expect(row()).toMatchObject({ autoCompactNudge: false, autoCompactNudgeFirst: 0.4, autoCompactNudgeSecond: 0.5 })
    // The previous build's save: autoCompact written back as the two fields it knows, over the row it read
    store.settings.setAppSetting(KEY, JSON.stringify({ ...row(), autoCompact: { controlled: true, share: 0.7 } }))
    expect(mgr.preferences.store.uiPreferences().autoCompact).toEqual({ controlled: true, share: 0.7, idleShare: 0.4, nudge: false, nudgeFirst: 0.4, nudgeSecond: 0.5 })
    // Back to the default second share: null is stored, and it follows the share again
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: null } }).saved.autoCompact).toMatchObject({ share: 0.7, nudgeSecond: null })
    expect(mgr.preferences.store.uiPreferences().autoCompact).toMatchObject({ nudgeSecond: null })
    expect(row().autoCompactNudgeFirst).toBe(0.4)
  })

  it('refuses a chosen second share under 15%: the first one sits 5 points under it and not under 10% (#2487)', () => {
    const { mgr } = setup(JSON.stringify({ textSize: 1 }))
    // At 10% both reminders would sit at the floor, a pair a linked machine refuses as a whole
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.1 } })).toThrow(/must be at least 15%/)
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.14 } })).toThrow(/must be at least 15%/)
    expect(mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
    const saved = mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.15 } }).saved.autoCompact
    expect(saved?.nudgeSecond).toBe(0.15)
    expect(nudgeShares(saved!)).toEqual({ first: 0.1, second: 0.15 })
  })

  it('holds the second share at 15% at the lowest tool share, when it follows the share (#2487)', () => {
    const { mgr } = setup(JSON.stringify({ textSize: 1, autoCompact: { controlled: true, share: 0.2 } }))
    expect(nudgeShares(mgr.preferences.store.uiPreferences().autoCompact!)).toEqual({ first: 0.1, second: 0.15 })
  })

  it('reads a second share stored under 15% as 15%, so a hub pushes a setting every linked machine takes (#2487)', () => {
    for (const stored of [0.1, 0.12, 0.14]) {
      const hub = setup(JSON.stringify({ textSize: 1, autoCompactNudgeSecond: stored })).mgr
      expect(hub.preferences.store.uiPreferences().autoCompact).toMatchObject({ nudgeSecond: 0.15 })
      expect(nudgeShares(hub.preferences.store.uiPreferences().autoCompact!)).toEqual({ first: 0.1, second: 0.15 })
      // The push is the whole setting as read, sent to a machine that holds something else
      const machine = setup(JSON.stringify({ textSize: 1, autoCompactNudgeSecond: 0.4 })).mgr
      expect(machine.preferences.store.setUiPreferences({ autoCompact: hub.preferences.store.uiPreferences().autoCompact! }).saved.autoCompact).toMatchObject({ nudgeFirst: 0.1, nudgeSecond: 0.15 })
    }
  })

  it('refuses a second share at or above the share agents compact at, judging a patch that moves both on the new share (#1492)', () => {
    const { mgr } = setup(JSON.stringify({ textSize: 1 }))
    // The share is 65% unless changed
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.65 } })).toThrow(/at least 5 points below the share agents compact at \(65%\)/)
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.7 } })).toThrow(/must be at least 5 points below/)
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.63 } })).toThrow(/must be at least 5 points below/)
    expect(mgr.preferences.store.uiPreferences().autoCompact).toBeUndefined()
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.55 } }).saved.autoCompact?.nudgeSecond).toBe(0.55)
    // The new share counts when the patch carries both
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5, nudgeSecond: 0.55 } })).toThrow(/\(50%\)/)
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.7, nudgeSecond: 0.65 } }).saved.autoCompact).toMatchObject({ share: 0.7, nudgeSecond: 0.65 })
    // Nothing of the refused change was written
    expect(mgr.preferences.store.uiPreferences().autoCompact).toMatchObject({ share: 0.7, nudgeSecond: 0.65 })
    // A share lowered under a second share chosen before takes it down: the setting stays one that can be saved again whole
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.5 } }).saved.autoCompact).toMatchObject({ share: 0.5, nudgeSecond: 0.45 })
    expect(nudgeShares(mgr.preferences.store.uiPreferences().autoCompact!).second).toBe(0.45)
  })

  it('judges the whole setting that results, so what prefs.get gives can always be sent back whole (#1504 review)', () => {
    const { mgr, store, row } = setup(JSON.stringify({ textSize: 1 }))
    mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.55 } })
    // The share alone is lowered under the stored second: accepted, and the second goes down with it (read back as saved)
    const lowered = mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.4 } }).saved.autoCompact
    expect(lowered).toMatchObject({ share: 0.4, nudgeSecond: 0.35 })
    expect(row().autoCompactNudgeSecond).toBe(0.35)
    // What a hub pushes to a linked machine (`offerHubSettings`): the whole setting, as prefs.get reads it
    const pushed = mgr.preferences.store.uiPreferences().autoCompact
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { ...pushed } })).not.toThrow()
    // A share moved by an older build under the stored second (it saves the record's two fields only) reads held, and sends whole
    store.settings.setAppSetting(KEY, JSON.stringify({ ...row(), autoCompactNudgeSecond: 0.55, autoCompact: { controlled: true, share: 0.4 } }))
    expect(mgr.preferences.store.uiPreferences().autoCompact).toMatchObject({ share: 0.4, nudgeSecond: 0.35 })
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { ...mgr.preferences.store.uiPreferences().autoCompact } })).not.toThrow()
    // A share lowered further holds the second 5 points under it again, and the first in force follows it down, not the other way
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.3 } }).saved.autoCompact).toMatchObject({ share: 0.3, nudgeFirst: 0.2, nudgeSecond: 0.25 })
    expect(row().autoCompactNudgeSecond).toBe(0.25)
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { ...mgr.preferences.store.uiPreferences().autoCompact } })).not.toThrow()
  })

  it('refuses a first share that is not below the chosen second, as an input refusal and not an internal error (#1504 review)', () => {
    const { mgr } = setup(JSON.stringify({ textSize: 1 }))
    const refused = (patch: UiPreferencesPatch) => {
      try {
        mgr.preferences.store.setUiPreferences(patch)
      } catch (err) {
        return err as Error & { code?: string; data?: unknown; retryable?: boolean }
      }
      throw new Error('was not refused')
    }
    const both = refused({ autoCompact: { nudgeFirst: 0.5, nudgeSecond: 0.3 } })
    expect(both.message).toMatch(/second reminder \(30%\) must be above the first \(50%\)/)
    expect(both).toMatchObject({ code: 'refused', retryable: false, data: { reason: 'bad_value' } })
    // Each alone, judged against the other as stored
    mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.4 } })
    expect(refused({ autoCompact: { nudgeFirst: 0.45 } }).message).toMatch(/must be above the first \(45%\)/)
    // A first share the person chose is judged against a second one; one never chosen is not (it is held under the second)
    mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeFirst: 0.3 } })
    expect(refused({ autoCompact: { nudgeSecond: 0.3 } }).message).toMatch(/must be above the first \(30%\)/)
    // The second share above the tool's: the same refusal, with the code
    expect(refused({ autoCompact: { nudgeSecond: 0.7 } })).toMatchObject({ code: 'refused', data: { reason: 'bad_value' } })
    expect(mgr.preferences.store.uiPreferences().autoCompact).toMatchObject({ nudgeFirst: 0.3, nudgeSecond: 0.4 })
    // The default second share (null) has no such order: a first share over it is held 5 points under it (`nudgeShares`)
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: null, nudgeFirst: 0.55 } }).saved.autoCompact).toMatchObject({ nudgeFirst: 0.5, nudgeSecond: null })
  })

  it('a second reminder chosen without a first one is kept, whatever the default first share is: the first is held under it', () => {
    for (const second of [0.2, 0.35, 0.4, 0.45]) {
      // The record an earlier build wrote: only the second share was ever chosen
      const { mgr } = setup(JSON.stringify({ autoCompact: { controlled: true, share: 0.6 }, autoCompactNudgeSecond: second }))
      expect(mgr.preferences.store.uiPreferences().autoCompact, String(second)).toMatchObject({ share: 0.6, nudgeSecond: second, nudgeFirst: Math.round((second - 0.05) * 100) / 100 })
      expect(nudgeShares(mgr.preferences.store.uiPreferences().autoCompact!).second).toBe(second)
    }
    // Choosing only the second share is accepted, as the first was never chosen, and what is read can be sent back whole
    const { mgr, row } = setup(JSON.stringify({ textSize: 1 }))
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.4 } }).saved.autoCompact).toMatchObject({ nudgeFirst: 0.35, nudgeSecond: 0.4 })
    expect(row().autoCompactNudgeFirst).toBeUndefined()
    // The first is back at its own share when the second goes back to following the share
    expect(mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: null } }).saved.autoCompact).toMatchObject({ nudgeFirst: 0.45, nudgeSecond: null })
    mgr.preferences.store.setUiPreferences({ autoCompact: { nudgeSecond: 0.4 } })
    expect(() => mgr.preferences.store.setUiPreferences({ autoCompact: { ...mgr.preferences.store.uiPreferences().autoCompact } })).not.toThrow()
  })

  it('a broken row reads as the defaults, says so once with the row name, and the next change replaces it', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { mgr, row } = setup('{"textSize": 1.1, ')
    // "Allow auto from a linked computer" alone reads as off from a damaged record (#1273), and is written so
    expect(mgr.preferences.store.uiPreferences()).toEqual({ ...DEFAULT_UI_PREFERENCES, hubAuto: false })
    mgr.preferences.store.uiPreferences()
    expect(said.mock.calls.filter(([line]) => String(line).includes(`app_settings.${KEY}`))).toHaveLength(1)
    mgr.preferences.store.setUiPreferences({ textSize: 1 })
    expect(row()).toEqual({ textSize: 1, hubAuto: false })
  })

  /*
   * Owner decision 2026-10-20: "Let sessions look at other sessions" is always on. The field stays in the record for
   * older builds; a false one stored before is not read, and one an older window sends is not stored
   */
  it('reads the session tools as on whatever the record holds, and does not store an "off" an older window sends', () => {
    const { mgr, row } = setup(JSON.stringify({ sessionTools: false, textSize: 1.1 }))
    expect(mgr.preferences.store.uiPreferences().sessionTools).toBe(true)
    expect(mgr.preferences.store.setUiPreferences({ sessionTools: false, sendWithModifierEnter: true }).saved.sessionTools).toBe(true)
    expect(row()).toMatchObject({ sessionTools: false, sendWithModifierEnter: true })
    expect(mgr.preferences.store.uiPreferences().sessionTools).toBe(true)
    const fresh = setup(JSON.stringify({}))
    fresh.events.length = 0
    fresh.mgr.preferences.store.setUiPreferences({ sessionTools: false })
    // Nothing changed, so no window is told to read again
    expect(fresh.events).not.toContain('prefs_changed')
    expect(fresh.row()).not.toHaveProperty('sessionTools')
    expect(fresh.mgr.preferences.store.uiPreferences().sessionTools).toBe(true)
  })

  // #1273: an unrelated change over a damaged record must not drop the switch, as absent reads as on
  it('keeps a damaged "Allow auto from a linked computer" off when another setting is saved over it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = setup('{"hubAuto": false, "textSize": 1.1, ')
    expect(broken.mgr.preferences.store.setUiPreferences({ textSize: 1 }).saved.hubAuto).toBe(false)
    expect(broken.row()).toMatchObject({ hubAuto: false })
    expect(broken.mgr.preferences.store.uiPreferences().hubAuto).toBe(false)
    const odd = setup(JSON.stringify({ hubAuto: 'no' }))
    odd.mgr.preferences.store.setUiPreferences({ textSize: 1 })
    expect(odd.row()).toMatchObject({ hubAuto: false })
    // The person's own choice over a damaged record is what is written
    const chosen = setup('{"textSize": 1.1, ')
    chosen.mgr.preferences.store.setUiPreferences({ hubAuto: true })
    expect(chosen.mgr.preferences.store.uiPreferences().hubAuto).toBe(true)
  })

  /*
   * Reading is not a change (#384): the text size moves out of an old workspace snapshot once, on the first read that
   * finds no `textSize` in the record. A broken row has no field either, so that read wrote `{ textSize }` over it,
   * before the person had changed anything, and the next build to read it found every other choice gone.
   */
  /*
   * The notification switches moved from the workspace snapshot into this record (#1306), as the text size did. The first read
   * that finds none takes the snapshot's, field by field, and writes the record once; after that the record is the source.
   */
  describe('the notification switches (#1306)', () => {
    const snapshot = { approval: false, error: true, done: true, allDone: true, whenFocused: false, sound: 'loud', volume: 11 }

    it("come across from the workspace snapshot once, a switch it lacks or holds wrongly taking its default", () => {
      const store = new Store()
      store.settings.saveWorkspace({ notifyPolicy: snapshot })
      store.settings.setAppSetting(KEY, JSON.stringify({ laterField: 1 }))
      const mgr = testHost(store, new Map(), () => {})
      expect(mgr.preferences.store.uiPreferences().notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false })
      // What another build wrote stayed
      expect(JSON.parse(store.settings.appSetting(KEY)!)).toEqual({ laterField: 1, notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, approval: false } })
    })

    it('are the record\'s from then on: a snapshot an older window writes later does not override a switch chosen since', () => {
      const store = new Store()
      store.settings.saveWorkspace({ notifyPolicy: snapshot })
      const mgr = testHost(store, new Map(), () => {})
      mgr.preferences.store.setUiPreferences({ notifyPolicy: { sound: false } })
      store.settings.saveWorkspace({ notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, approval: true, sound: true } })
      expect(mgr.preferences.store.uiPreferences().notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false, sound: false })
    })

    it('are merged one by one: a patch carrying one switch leaves the others, and the answer is the record after the write', () => {
      const { mgr, row } = setup(JSON.stringify({ notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, error: false } }))
      const out = mgr.preferences.store.setUiPreferences({ notifyPolicy: { whenFocused: true } }).saved
      expect(out.notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, error: false, whenFocused: true })
      expect(row().notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, error: false, whenFocused: true })
    })

    it('are announced to every window with prefs_changed, and a read announces nothing', () => {
      const events: string[] = []
      const mgr = testHost(new Store(), new Map(), (e) => events.push(e.type))
      mgr.preferences.store.uiPreferences()
      expect(events).toEqual([])
      mgr.preferences.store.setUiPreferences({ notifyPolicy: { sound: false } })
      mgr.preferences.store.setUiPreferences({})
      expect(events).toEqual(['prefs_changed'])
    })

    it("start from the snapshot's switches when the row is broken, so one change does not reset the others", () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = new Store()
      store.settings.saveWorkspace({ notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, approval: false } })
      store.settings.setAppSetting(KEY, '{"notifyPolicy": ')
      const mgr = testHost(store, new Map(), () => {})
      const out = mgr.preferences.store.setUiPreferences({ notifyPolicy: { sound: false } }).saved
      // The window showed the snapshot's switches; the change keeps them, as the replaced row now holds
      expect(out.notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false, sound: false })
      expect(JSON.parse(store.settings.appSetting(KEY)!).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false, sound: false })
    })

    it('are not written over a broken row by reading it, and a switch a build does not know is dropped on reading', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = new Store()
      store.settings.saveWorkspace({ notifyPolicy: snapshot })
      store.settings.setAppSetting(KEY, '{"notifyPolicy": ')
      const mgr = testHost(store, new Map(), () => {})
      expect(mgr.preferences.store.uiPreferences().notifyPolicy).toBeUndefined()
      expect(store.settings.appSetting(KEY)).toBe('{"notifyPolicy": ')
      const { mgr: mgr2 } = setup(JSON.stringify({ notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, volume: 11, sound: 'loud' } }))
      expect(mgr2.preferences.store.uiPreferences().notifyPolicy).toEqual({ approval: true, error: true, done: true, allDone: true, whenFocused: false, sound: true })
    })
  })

  it('a broken row is not written over by reading it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = new Store()
    store.settings.setAppSetting(KEY, '{"textSize": 1.1, ')
    const mgr = testHost(store, new Map(), () => {})
    expect(mgr.preferences.store.uiPreferences()).toEqual({ ...DEFAULT_UI_PREFERENCES, hubAuto: false })
    expect(store.settings.appSetting(KEY)).toBe('{"textSize": 1.1, ')
  })
})
