import { z } from 'zod'
import { hubAutoOf, type UiPreferences } from './preferences.js'

/** A session's preset (owner 12-06, docs/security-boundaries/presets.md): `ask` starts the CLI with the person's own settings, `auto` rarely asks (the cards `PRESET_ASKS` does not decide, and a risky machine start) */
export const PermissionPreset = z.enum(['ask', 'auto'])
export type PermissionPreset = z.infer<typeof PermissionPreset>

/** The preset the window names for a new session started without one: only a trusted project starts any */
export const NEW_SESSION_PRESET: PermissionPreset = 'auto'
/** A client that names none (a script), and the `SessionInfo` default */
export const HOST_DEFAULT_PRESET: PermissionPreset = 'ask'
/** A stored value this build does not know or an older one, a caller that is gone, an app call no session can be traced to */
export const UNKNOWN_PRESET: PermissionPreset = 'ask'

/** A stored or sent value as this build reads it: `auto`, anything else `UNKNOWN_PRESET` */
export function readPreset(value: unknown): PermissionPreset {
  return value === 'auto' ? 'auto' : UNKNOWN_PRESET
}

/** The lowest of these presets (none: `auto`, the identity) */
export function lowestPreset(...presets: readonly PermissionPreset[]): PermissionPreset {
  return presets.includes('ask') ? 'ask' : 'auto'
}

/** Whether a session under `child` may act for a session under `parent`: never with more than the parent's own permissions */
export function presetWithin(child: PermissionPreset, parent: PermissionPreset): boolean {
  return child === 'ask' || parent === 'auto'
}

/**
 * The preset a session a hub starts here runs under (#1273, `CreateSessionParams.fromHub`): `auto` only for an `auto` caller
 * while this computer's "Allow auto from a linked computer" is on (`UiPreferences.hubAuto`), else `ask` (#838, #1038). The hub
 * holds this computer's token, so the switch is the person's say over what Centralu's start_agent carries here, not a wall
 */
export function presetFromHub(
  params: { permissionPreset?: PermissionPreset; fromHub?: { callerPreset: PermissionPreset } },
  prefs: Pick<UiPreferences, 'hubAuto'>,
): PermissionPreset {
  const given = params.permissionPreset ?? HOST_DEFAULT_PRESET
  if (!params.fromHub) return given
  return params.fromHub.callerPreset === 'auto' && hubAutoOf(prefs) ? 'auto' : 'ask'
}

/** How the session settings and the app guide name each preset */
export const PRESET_WORDS: Readonly<Record<PermissionPreset, { label: string; hint: string }>> = {
  ask: { label: 'Ask', hint: "Your agent's own permission settings" },
  auto: { label: 'Auto', hint: 'Rarely asks' },
}

type Asks = 'always' | 'risky' | 'never'

/**
 * Which of Centralu's own actions raise a card under each preset (owner 12-06): the one place every card that depends on a
 * preset reads (`asksAbout`). `risky`, per row: appTool, a tool that does not run unasked (`runsUnasked`); handoff, a
 * successor above the caller's own preset (`presetWithin`); machineStart, a linked machine that does not take `auto`
 */
export const PRESET_ASKS = {
  ask: { appTool: 'risky', cloneProject: 'always', handoff: 'risky', updateApply: 'always', machineStart: 'always' },
  auto: { appTool: 'never', cloneProject: 'never', handoff: 'never', updateApply: 'never', machineStart: 'risky' },
} as const satisfies Record<PermissionPreset, Record<string, Asks>>

export type PresetAction = keyof (typeof PRESET_ASKS)['ask']

/** Whether `action` raises a card under `preset`; `risky`: the call is the kind its row's `risky` names */
export function asksAbout(preset: PermissionPreset, action: PresetAction, risky = true): boolean {
  const asks: Asks = PRESET_ASKS[preset][action]
  return asks === 'always' || (asks === 'risky' && risky)
}
