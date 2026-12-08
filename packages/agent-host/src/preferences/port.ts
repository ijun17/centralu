import type { hubOffer } from './hub-settings.js'
import type { adoptOpenedSettings } from './opened-settings.js'
import type { PreferencesFlow, PreferencesFlowHost } from './preferences-flow.js'
import type { ThemeFiles } from './themes.js'
import type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type { HubSettings } from './hub-settings.js'
export type { PreferenceChanges, PreferenceStays, PreferencePart, PreferencesAnswer, PreferencesFlowHost, PreferencesMethod, PreferencesTexts } from './preferences-flow.js'
export type { ThemeFiles } from './themes.js'
export type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type PreferencesDeps = { readonly host: UiPreferenceStoreHost & PreferencesFlowHost }

/**
 * The preferences, built once for the host: this host's stored preferences, the flow the Assistant's preference commands
 * run, the theme files main.ts makes with its data folder, and what other modules take of preferences
 */
export type HostPreferences = {
  readonly store: UiPreferenceStore
  readonly flow: PreferencesFlow
  themes(...args: ConstructorParameters<typeof ThemeFiles>): ThemeFiles
  readonly hubOffer: typeof hubOffer
  readonly adoptOpenedSettings: typeof adoptOpenedSettings
}
