import { HUB_PATH_MAX, agentDepthOf, autoCompactOf, type AutoCompact, type HubSettingsStamp, type UiPreferences, type UiPreferencesPatch } from '@cc/protocol'
import type { UiPreferenceStore } from '../sessions/ui-preferences.js'

/**
 * The settings a hub governs on the machines it links: when agents compact (#1376), how deep agents may start agents and how
 * many run per project (#2621). A machine starts and judges its own sessions from its own preferences, and a headless one has
 * no window to change them, so the hub tells it these at every connect and when one changes here. The hub on the link
 * governs (`setPreferences`): a machine's own change is replaced by its hub's next offer, and two hosts that link each other
 * settle on one value (`HubSettingsStamp`). Decided in docs/agent-host/delegation/start-agent-linked-machine.md
 */
export const HUB_SETTINGS = ['autoCompact', 'agentDepth', 'agentCeiling'] as const

export type HubSettings = { autoCompact: AutoCompact; agentDepth: number; agentCeiling: number | null }

/** The values in force here, as a machine is to apply them: a default is sent as its value, so the machine's own is replaced */
export function hubSettingsOf(prefs: UiPreferences): HubSettings {
  return { autoCompact: autoCompactOf(prefs), agentDepth: agentDepthOf(prefs), agentCeiling: prefs.agentCeiling ?? null }
}

const changesHubSettings = (patch: UiPreferencesPatch): boolean => HUB_SETTINGS.some((k) => patch[k] !== undefined)

type HubPrefs = Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'>

/** How an offered stamp stands to the one held here: later, the same change, or earlier (the host id ordering one time) */
function order(offered: HubSettingsStamp, held: HubSettingsStamp | null): 'newer' | 'same' | 'older' {
  if (held === null || offered.at > held.at || (offered.at === held.at && offered.host > held.host)) return 'newer'
  return offered.at === held.at && offered.host === held.host ? 'same' : 'older'
}

/**
 * Whether an offer is refused: one whose path is full; one whose path names this host, which came round a loop of links,
 * unless it is newer, else two hosts that link each other would hand it back and forth; and the change held here already
 */
function refusesOffer(offered: HubSettingsStamp, held: HubSettingsStamp | null, self: string): boolean {
  const via = offered.via ?? []
  if (via.length >= HUB_PATH_MAX) return true
  return via.includes(self) ? order(offered, held) !== 'newer' : order(offered, held) === 'same'
}

/** What this host offers its machines, itself added to the stamp's path; with no stamp held, at time 0, older than any change */
export function hubOffer(prefs: HubPrefs): { patch: HubSettings; stamp: HubSettingsStamp } {
  const self = prefs.hostId()
  const { at, host, via = [] } = prefs.hubStamp() ?? { at: 0, host: self }
  return { patch: hubSettingsOf(prefs.uiPreferences()), stamp: { at, host, via: [...via, self] } }
}

/**
 * `prefs.set` (#2621, #2632). The hub on the link governs: its offer is taken whatever stamp is held here, unless its path
 * (`via`) names this host, when it came round a loop of links and must be newer. Unstamped (a hub before stamps): taken, not
 * handed on. A change made here is stamped only on a host that links machines. `handOn`: whether its machines are told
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
    if (refusesOffer(by.stamp, held, prefs.hostId())) return { saved: prefs.uiPreferences(), handOn: false }
    return { saved: prefs.setUiPreferences(patch, by.stamp).saved, handOn: by.linksMachines }
  }
  if (by.fromHub) return { saved: prefs.setUiPreferences(patch, null).saved, handOn: false }
  const stamp = by.linksMachines ? { at: Math.max(now, (held?.at ?? 0) + 1), host: prefs.hostId() } : null
  const { saved, changed } = prefs.setUiPreferences(patch, stamp)
  return { saved, handOn: changed && by.linksMachines }
}
