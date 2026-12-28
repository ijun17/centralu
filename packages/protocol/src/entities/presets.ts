import { z } from 'zod'
import { hubAutoOf, type UiPreferences } from './preferences.js'

export const PermissionPreset = z.enum(['ask', 'auto'])
export type PermissionPreset = z.infer<typeof PermissionPreset>

export const NEW_SESSION_PRESET: PermissionPreset = 'auto'
export const HOST_DEFAULT_PRESET: PermissionPreset = 'ask'
export const UNKNOWN_PRESET: PermissionPreset = 'ask'

export function readPreset(value: unknown): PermissionPreset {
  return value === 'auto' ? 'auto' : UNKNOWN_PRESET
}

export function lowestPreset(...presets: readonly PermissionPreset[]): PermissionPreset {
  return presets.includes('ask') ? 'ask' : 'auto'
}

export function presetWithin(child: PermissionPreset, parent: PermissionPreset): boolean {
  return child === 'ask' || parent === 'auto'
}

export function presetFromHub(
  params: { permissionPreset?: PermissionPreset; fromHub?: { callerPreset: PermissionPreset } },
  prefs: Pick<UiPreferences, 'hubAuto'>,
): PermissionPreset {
  const given = params.permissionPreset ?? HOST_DEFAULT_PRESET
  if (!params.fromHub) return given
  return params.fromHub.callerPreset === 'auto' && hubAutoOf(prefs) ? 'auto' : 'ask'
}

export const PRESET_WORDS: Readonly<Record<PermissionPreset, { label: string; hint: string }>> = {
  ask: { label: 'Ask', hint: "Agent's own settings" },
  auto: { label: 'Auto', hint: 'Rarely asks' },
}
