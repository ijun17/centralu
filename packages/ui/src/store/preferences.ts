import { autoCompactOf, errorMessage, DEFAULT_UI_PREFERENCES, notifyPolicyOf, parseUiPreferences } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { cachedThemeFiles } from '../app/theme.js'
import { goodThemes } from './connection.js'
import { shownFirst } from './shownFirst.js'

let prefsSaves = 0
let prefsRefreshWaiting = false

function prefsSaved(get: () => { refreshPrefs(): Promise<void> }): void {
  prefsSaves--
  if (prefsSaves === 0 && prefsRefreshWaiting) {
    prefsRefreshWaiting = false
    void get().refreshPrefs()
  }
}

export const preferenceState = (): Pick<AppState, 'prefs' | 'lastGoodThemes'> => ({
  prefs: DEFAULT_UI_PREFERENCES,
  lastGoodThemes: cachedThemeFiles(),
})

type PreferenceActions = Pick<AppState, 'refreshThemes' | 'refreshPrefs' | 'setPrefs' | 'setNotifyPolicy'>

export const preferenceActions = (set: StoreSet, get: StoreGet): PreferenceActions => ({
  async refreshThemes() {
    const platform = get().platform
    if (!platform) return
    try {
      const themeFiles = await platform.themes.list()
      set((st) => ({ themeFiles, lastGoodThemes: goodThemes(st.lastGoodThemes, themeFiles) }))
    } catch {}
  },

  async refreshPrefs() {
    const platform = get().platform
    if (!platform) return
    if (prefsSaves > 0) {
      prefsRefreshWaiting = true
      return
    }
    try {
      const prefs = parseUiPreferences(await platform.prefs.get())
      if (prefsSaves > 0) {
        prefsRefreshWaiting = true
        return
      }
      set((s) => ({ prefs: { ...prefs, notifyPolicy: prefs.notifyPolicy ?? s.prefs.notifyPolicy } }))
    } catch {}
  },

  async setPrefs(patch) {
    const platform = get().platform
    if (!platform) return
    const now = get().prefs
    const merged = {
      ...patch,
      ...(patch.notifyPolicy && { notifyPolicy: { ...notifyPolicyOf(now), ...patch.notifyPolicy } }),
      ...(patch.autoCompact && { autoCompact: { ...autoCompactOf(now), ...patch.autoCompact } }),
    }
    const shown = Object.entries(merged).filter(([, v]) => v !== undefined)
    prefsSaves++
    let saving: Promise<unknown> | null = null
    const save = () => (saving ??= platform.prefs.set({ patch }))
    const answers = await Promise.allSettled(
      shown.map(([key, v]) =>
        shownFirst({ key: `prefs:${key}`, read: (): unknown => Reflect.get(get().prefs, key), write: (w) => set((s) => ({ prefs: { ...s.prefs, [key]: w } })) }, v, save),
      ),
    )
    const refused = answers.find((a): a is PromiseRejectedResult => a.status === 'rejected')
    try {
      if (refused) throw refused.reason
      const saved = parseUiPreferences(await save())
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
    const changed = Object.fromEntries(Object.entries(notifyPolicy).filter(([k, v]) => Reflect.get(before, k) !== v))
    const platform = get().platform
    if (!platform || Object.keys(changed).length === 0) return
    prefsSaves++
    platform.prefs
      .set({ patch: { notifyPolicy: changed } })
      .catch((e: unknown) => set({ toast: `Could not save that: ${errorMessage(e)}` }))
      .finally(() => prefsSaved(get))
  },
})
