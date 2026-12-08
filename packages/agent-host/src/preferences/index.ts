import { hubOffer } from './hub-settings.js'
import { adoptOpenedSettings } from './opened-settings.js'
import { PreferencesFlow } from './preferences-flow.js'
import { ThemeFiles } from './themes.js'
import { UiPreferenceStore } from './ui-preferences.js'
import type { HostPreferences, PreferencesDeps } from './port.js'

export type {
  HostPreferences, HubSettings, PreferenceStays, PreferencePart, PreferencesAnswer, PreferencesDeps, PreferencesFlowHost, PreferencesRequest, PreferencesTexts, ThemeFiles,
  UiPreferenceStore, UiPreferenceStoreHost,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The preferences, built once for the host (docs/architecture.md §2) */
export function wire(deps: PreferencesDeps): HostPreferences {
  return {
    store: new UiPreferenceStore(deps.host),
    flow: new PreferencesFlow(deps.host),
    themes: (...args) => new ThemeFiles(...args),
    hubOffer,
    adoptOpenedSettings,
  }
}
