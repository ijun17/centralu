import { agentDepthOf, autoCompactOf, type AutoCompact, type UiPreferences, type UiPreferencesPatch } from '@cc/protocol'

/**
 * The settings a hub governs on the machines it links: when agents compact (#1376), how deep agents may start agents and how
 * many run per project (#2621). A machine starts and judges its own sessions from its own preferences, and a headless one has
 * no window to change them, so the hub tells it these at every connect and when one changes here. The hub's value wins
 */
export const HUB_SETTINGS = ['autoCompact', 'agentDepth', 'agentCeiling'] as const

export type HubSettings = { autoCompact: AutoCompact; agentDepth: number; agentCeiling: number | null }

/** The values in force here, as a machine is to apply them: a default is sent as its value, so the machine's own is replaced */
export function hubSettingsOf(prefs: UiPreferences): HubSettings {
  return { autoCompact: autoCompactOf(prefs), agentDepth: agentDepthOf(prefs), agentCeiling: prefs.agentCeiling ?? null }
}

/** Whether a change of preferences here is one the linked machines are to be told */
export const changesHubSettings = (patch: UiPreferencesPatch): boolean => HUB_SETTINGS.some((k) => patch[k] !== undefined)
