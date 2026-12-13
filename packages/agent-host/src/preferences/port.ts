import type { hubOffer } from './hub-settings.js'
import type { adoptOpenedSettings } from './opened-settings.js'
import type { PreferencesFlow, PreferencesFlowHost } from './preferences-flow.js'
import type { ThemeFiles } from './themes.js'
import type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type { HubSettings } from './hub-settings.js'
export type { PreferenceStays, PreferencePart, PreferencesFlowHost, PreferencesMethod, PreferencesTexts } from './preferences-flow.js'
export type { ThemeFiles } from './themes.js'
export type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type PreferencesDeps = { readonly host: UiPreferenceStoreHost & PreferencesFlowHost }

export type HostPreferences = {
  readonly store: UiPreferenceStore
  readonly flow: PreferencesFlow
  themes(...args: ConstructorParameters<typeof ThemeFiles>): ThemeFiles
  readonly hubOffer: typeof hubOffer
  readonly adoptOpenedSettings: typeof adoptOpenedSettings
}
