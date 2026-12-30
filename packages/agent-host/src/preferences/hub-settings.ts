import { HUB_PATH_MAX, agentDepthOf, autoCompactOf, type AgentModels, type AutoCompact, type HubSettingsStamp, type UiPreferences, type UiPreferencesPatch } from '@cc/protocol'
import type { UiPreferenceStore } from './ui-preferences.js'

export const HUB_SETTINGS = ['autoCompact', 'agentDepth', 'agentModels'] as const

export type HubSettings = { autoCompact: AutoCompact; agentDepth: number; agentModels: AgentModels }

export function hubSettingsOf(prefs: UiPreferences): HubSettings {
  return { autoCompact: autoCompactOf(prefs), agentDepth: agentDepthOf(prefs), agentModels: prefs.agentModels ?? {} }
}

const changesHubSettings = (patch: UiPreferencesPatch): boolean => HUB_SETTINGS.some((k) => patch[k] !== undefined)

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
