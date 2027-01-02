import {
  HUB_PATH_MAX, agentDepthOf, autoCompactOf, autoContinueOf, sleepAfterOf, updatesAgentClisOf,
  type HubSettingsStamp, type UiPreferences, type UiPreferencesPatch,
} from '@cc/protocol'
import type { UiPreferenceStore } from './ui-preferences.js'

const FOLLOWS_HUB = {
  sendWithModifierEnter: false,
  themeMode: false,
  themeDark: false,
  themeLight: false,
  accent: false,
  bodyFont: false,
  codeFont: false,
  lineHeight: false,
  textSize: false,
  sessionTools: false,
  agentCeiling: false,
  agentDepth: agentDepthOf,
  agentModels: (prefs) => prefs.agentModels ?? {},
  continueAfterLimit: (prefs) => autoContinueOf(prefs).limit,
  continueOnNetwork: (prefs) => autoContinueOf(prefs).network,
  sleepAfterMinutes: sleepAfterOf,
  updateAgentClis: updatesAgentClisOf,
  foldedGroups: false,
  pages: false,
  sidebarLayout: false,
  notifyPolicy: false,
  autoCompact: autoCompactOf,
} as const satisfies { [K in keyof Required<UiPreferences>]: false | ((prefs: UiPreferences) => UiPreferences[K]) }

const HUB_SETTINGS = Object.entries(FOLLOWS_HUB).flatMap(([key, valueOf]) => (valueOf ? [{ key, valueOf }] : []))

export type HubSettings = UiPreferencesPatch

export function hubSettingsOf(prefs: UiPreferences): HubSettings {
  return Object.fromEntries(HUB_SETTINGS.map(({ key, valueOf }) => [key, valueOf(prefs)]))
}

const changesHubSettings = (patch: UiPreferencesPatch): boolean => Object.entries(patch).some(([k, v]) => v !== undefined && HUB_SETTINGS.some(({ key }) => key === k))

type HubPrefs = Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'>

function order(offered: HubSettingsStamp, held: HubSettingsStamp | null): 'newer' | 'same' | 'older' {
  if (held === null || offered.at > held.at || (offered.at === held.at && offered.host > held.host)) return 'newer'
  return offered.at === held.at && offered.host === held.host ? 'same' : 'older'
}

function refusesOffer(offered: HubSettingsStamp, held: HubSettingsStamp | null, self: string): boolean {
  const via = offered.via ?? []
  return via.length >= HUB_PATH_MAX || (via.includes(self) && order(offered, held) !== 'newer')
}

export function hubOffer(prefs: HubPrefs): { patch: HubSettings; stamp: HubSettingsStamp } {
  const self = prefs.hostId()
  const { at, host, via = [] } = prefs.hubStamp() ?? { at: 0, host: self }
  return { patch: hubSettingsOf(prefs.uiPreferences()), stamp: { at, host, via: [...via, self] } }
}

export function setPreferences(
  prefs: HubPrefs,
  patch: UiPreferencesPatch,
  by: { stamp?: HubSettingsStamp; fromHub: boolean; linksMachines: boolean },
  now = Date.now(),
): { saved: UiPreferences; handOn: boolean } {
  if (!changesHubSettings(patch)) return { saved: prefs.setUiPreferences(patch).saved, handOn: false }
  const held = prefs.hubStamp()
  if (by.stamp) {
    if (refusesOffer(by.stamp, held, prefs.hostId())) return { saved: prefs.uiPreferences(), handOn: false }
    const { saved, changed } = prefs.setUiPreferences(patch, order(by.stamp, held) === 'same' ? undefined : by.stamp)
    return { saved, handOn: changed && by.linksMachines }
  }
  if (by.fromHub) return { saved: prefs.setUiPreferences(patch, null).saved, handOn: false }
  const stamp = by.linksMachines ? { at: Math.max(now, (held?.at ?? 0) + 1), host: prefs.hostId() } : null
  const { saved, changed } = prefs.setUiPreferences(patch, stamp)
  return { saved, handOn: changed && by.linksMachines }
}
