import { autoCompactOf, errorMessage, DEFAULT_UI_PREFERENCES, notifyPolicyOf, parseUiPreferences } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { cachedThemeFiles } from '../app/theme.js'
import { goodThemes } from './connection.js'
import { shownFirst } from './shownFirst.js'

/**
 * This window's preference saves in flight (#1306). Its own `prefs_changed` comes back too, and a read during a save
 * could put an older record over the change (#666), so the read waits for the saves.
 */
let prefsSaves = 0
let prefsRefreshWaiting = false

function prefsSaved(get: () => { refreshPrefs(): Promise<void> }): void {
  prefsSaves--
  if (prefsSaves === 0 && prefsRefreshWaiting) {
    prefsRefreshWaiting = false
    void get().refreshPrefs()
  }
}

/** The person's preferences and themes as the window starts */
export const preferenceState = (): Pick<AppState, 'prefs' | 'lastGoodThemes'> => ({
  prefs: DEFAULT_UI_PREFERENCES,
  // What the last run showed stands in for a custom theme whose file is broken when the window starts (`cachedThemeFiles`)
  lastGoodThemes: cachedThemeFiles(),
})

type PreferenceActions = Pick<AppState, 'refreshThemes' | 'refreshPrefs' | 'setPrefs' | 'setNotifyPolicy'>

/** The person's preferences, which the host keeps, and the theme files, read again when they change */
export const preferenceActions = (set: StoreSet, get: StoreGet): PreferenceActions => ({
  async refreshThemes() {
    const platform = get().platform
    if (!platform) return
    try {
      const themeFiles = await platform.themes.list()
      set((st) => ({ themeFiles, lastGoodThemes: goodThemes(st.lastGoodThemes, themeFiles) }))
    } catch {
      /* the folder could not be read this time — the screen keeps what it has */
    }
  },

  async refreshPrefs() {
    const platform = get().platform
    if (!platform) return
    // A save of this window's is on its way: the read waits for it
    if (prefsSaves > 0) {
      prefsRefreshWaiting = true
      return
    }
    try {
      const prefs = parseUiPreferences(await platform.prefs.load())
      // A save started meanwhile: this read may be older, so it is read again after
      if (prefsSaves > 0) {
        prefsRefreshWaiting = true
        return
      }
      // A host from before the switches answers without them: the window keeps the ones it has (the snapshot's, #2168)
      set((s) => ({ prefs: { ...prefs, notifyPolicy: prefs.notifyPolicy ?? s.prefs.notifyPolicy } }))
    } catch {
      /* the host did not answer this time — the screen keeps what it has */
    }
  },

  async setPrefs(patch) {
    const platform = get().platform
    if (!platform) return
    // Each key shown at once, put back if the write is refused (`shownFirst`). The notify switches and the compaction
    // settings are sent as what changes, and merged here as the host merges them
    const now = get().prefs
    const merged = {
      ...patch,
      ...(patch.notifyPolicy && { notifyPolicy: { ...notifyPolicyOf(now), ...patch.notifyPolicy } }),
      ...(patch.autoCompact && { autoCompact: { ...autoCompactOf(now), ...patch.autoCompact } }),
    }
    const shown = Object.entries(merged).filter(([, v]) => v !== undefined)
    prefsSaves++
    let saving: Promise<unknown> | null = null
    const save = () => (saving ??= platform.prefs.save(patch))
    const answers = await Promise.allSettled(
      shown.map(([key, v]) =>
        shownFirst({ key: `prefs:${key}`, read: (): unknown => Reflect.get(get().prefs, key), write: (w) => set((s) => ({ prefs: { ...s.prefs, [key]: w } })) }, v, save),
      ),
    )
    const refused = answers.find((a): a is PromiseRejectedResult => a.status === 'rejected')
    try {
      if (refused) throw refused.reason
      const saved = parseUiPreferences(await save())
      // Only what this patch wrote (#666), and only where the screen still shows it: a host from before a field answers
      // without it, a fold saved meanwhile may be missing from its record, and a later change on its way is not undone
      const still = new Map(shown)
      set((s) => ({
        prefs: {
          ...s.prefs,
          ...Object.fromEntries(
            Object.keys(patch)
              .filter((k) => k in saved && Object.is(Reflect.get(s.prefs, k), still.get(k)))
              .map((k) => [k, Reflect.get(saved, k)]),
          ),
        },
      }))
    } catch (e) {
      set({ toast: `Could not save that: ${errorMessage(e)}` })
    } finally {
      prefsSaved(get)
    }
  },

  setNotifyPolicy(notifyPolicy) {
    const before = notifyPolicyOf(get().prefs)
    set((s) => ({ prefs: { ...s.prefs, notifyPolicy } }))
    // The host keeps them (#1306): only the switches that changed
    const changed = Object.fromEntries(Object.entries(notifyPolicy).filter(([k, v]) => Reflect.get(before, k) !== v))
    const platform = get().platform
    if (!platform || Object.keys(changed).length === 0) return
    prefsSaves++
    platform.prefs
      .save({ notifyPolicy: changed })
      .catch((e: unknown) => set({ toast: `Could not save that: ${errorMessage(e)}` }))
      .finally(() => prefsSaved(get))
  },
})
