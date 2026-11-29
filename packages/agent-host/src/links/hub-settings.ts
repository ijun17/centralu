import { agentDepthOf, autoCompactOf, type AutoCompact, type HubSettingsStamp, type UiPreferences, type UiPreferencesPatch } from '@cc/protocol'
import type { UiPreferenceStore } from '../sessions/ui-preferences.js'

/**
 * The settings a hub governs on the machines it links: when agents compact (#1376), how deep agents may start agents and how
 * many run per project (#2621). A machine starts and judges its own sessions from its own preferences, and a headless one has
 * no window to change them, so the hub tells it these at every connect and when one changes here. The newest change wins
 * (`HubSettingsStamp`): a machine's own change is replaced by its hub's next offer, and two hosts that link each other settle on
 * the later of their changes. Decided in docs/agent-host/delegation/start-agent-linked-machine.md
 */
export const HUB_SETTINGS = ['autoCompact', 'agentDepth', 'agentCeiling'] as const

export type HubSettings = { autoCompact: AutoCompact; agentDepth: number; agentCeiling: number | null }

/** The values in force here, as a machine is to apply them: a default is sent as its value, so the machine's own is replaced */
export function hubSettingsOf(prefs: UiPreferences): HubSettings {
  return { autoCompact: autoCompactOf(prefs), agentDepth: agentDepthOf(prefs), agentCeiling: prefs.agentCeiling ?? null }
}

const changesHubSettings = (patch: UiPreferencesPatch): boolean => HUB_SETTINGS.some((k) => patch[k] !== undefined)

type HubPrefs = Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'>

/** Strictly newer: an equal stamp is the offer already taken, and taking it again would hand it round for ever */
export function newerStamp(offered: HubSettingsStamp, held: HubSettingsStamp | null): boolean {
  return held === null || offered.at > held.at || (offered.at === held.at && offered.host > held.host)
}

/** What this host offers its machines. A host that never stamped its settings stamps them at time 0: any change made anywhere is newer */
export function hubOffer(prefs: HubPrefs): { patch: HubSettings; stamp: HubSettingsStamp } {
  let stamp = prefs.hubStamp()
  if (!stamp) {
    stamp = { at: 0, host: prefs.hostId() }
    prefs.setUiPreferences({}, stamp)
  }
  return { patch: hubSettingsOf(prefs.uiPreferences()), stamp }
}

/**
 * `prefs.set` (#2621). `stamp`: a hub's offer, taken only when newer than the stamp held here; `fromHub` without one: a hub
 * from before stamps, older than any stamped value. A change made here is stamped now on a host that links machines, and
 * drops the stamp on one that does not, so its hub's next offer replaces it. `handOn`: whether this host's machines are told
 */
export function setPreferences(
  prefs: HubPrefs,
  patch: UiPreferencesPatch,
  by: { stamp?: HubSettingsStamp; fromHub: boolean; linksMachines: boolean },
  now = Date.now(),
): { saved: UiPreferences; handOn: boolean } {
  if (!changesHubSettings(patch)) return { saved: prefs.setUiPreferences(patch).saved, handOn: false }
  const held = prefs.hubStamp()
  if (by.stamp) {
    if (!newerStamp(by.stamp, held)) return { saved: prefs.uiPreferences(), handOn: false }
    return { saved: prefs.setUiPreferences(patch, by.stamp).saved, handOn: true }
  }
  if (by.fromHub) return { saved: held ? prefs.uiPreferences() : prefs.setUiPreferences(patch).saved, handOn: false }
  const stamp = by.linksMachines ? { at: Math.max(now, (held?.at ?? 0) + 1), host: prefs.hostId() } : null
  const { saved, changed } = prefs.setUiPreferences(patch, stamp)
  return { saved, handOn: changed && by.linksMachines }
}
