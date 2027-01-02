import type { startLooks } from './carried-looks.js'
import type { hubOffer } from './hub-settings.js'
import type { adoptOpenedSettings } from './opened-settings.js'
import type { PreferencesFlow, PreferencesFlowHost } from './preferences-flow.js'
import type { PageFiles } from './pages.js'
import type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type { HubSettings } from './hub-settings.js'
export type { PreferenceStays, PreferencePart, PreferencesFlowHost, PreferencesMethod, PreferencesTexts } from './preferences-flow.js'
export type { PageFiles } from './pages.js'
export type { UiPreferenceStore, UiPreferenceStoreHost } from './ui-preferences.js'

export type PreferencesDeps = { readonly host: UiPreferenceStoreHost & PreferencesFlowHost }

export type HostPreferences = {
  readonly store: UiPreferenceStore
  readonly flow: PreferencesFlow
  pages(...args: ConstructorParameters<typeof PageFiles>): PageFiles
  readonly startLooks: typeof startLooks
  readonly hubOffer: typeof hubOffer
  readonly adoptOpenedSettings: typeof adoptOpenedSettings
}
