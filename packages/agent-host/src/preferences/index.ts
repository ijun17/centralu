import { startLooks } from './carried-looks.js'
import { hubOffer } from './hub-settings.js'
import { adoptOpenedSettings } from './opened-settings.js'
import { PreferencesFlow } from './preferences-flow.js'
import { PageFiles } from './pages.js'
import { UiPreferenceStore } from './ui-preferences.js'
import type { HostPreferences, PreferencesDeps } from './port.js'

export type {
  HostPreferences, HubSettings, PreferenceStays, PreferencePart, PreferencesDeps, PreferencesFlowHost, PreferencesMethod, PreferencesTexts, PageFiles,
  UiPreferenceStore, UiPreferenceStoreHost,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: PreferencesDeps): HostPreferences {
  return {
    store: new UiPreferenceStore(deps.host),
    flow: new PreferencesFlow(deps.host),
    pages: (...args) => new PageFiles(...args),
    startLooks,
    hubOffer,
    adoptOpenedSettings,
  }
}
