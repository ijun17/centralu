import { z } from 'zod'
import { isRecord } from '../tolerant.js'
import { AgentModels } from './tools.js'
import { LAYOUT_LIMITS } from '../sidebar-layout/limits.js'

const LayoutText = z.string().max(LAYOUT_LIMITS.chars).nullable()

export const ThemeMode = z.enum(['dark', 'light', 'system'])
export type ThemeMode = z.infer<typeof ThemeMode>

export const TEXT_SIZES = [0.85, 0.925, 1, 1.1, 1.25] as const

export function nearestTextSize(value: number): number {
  let best: number = TEXT_SIZES[2]
  for (const step of TEXT_SIZES) if (Math.abs(step - value) < Math.abs(best - value)) best = step
  return best
}

export type NotifyPolicy = {
  approval: boolean
  error: boolean
  done: boolean
  allDone: boolean
  whenFocused: boolean
  sound: boolean
}

export const DEFAULT_NOTIFY_POLICY: NotifyPolicy = {
  approval: true,
  error: true,
  done: true,
  allDone: true,
  whenFocused: false,
  sound: true,
}

const isNotifyPolicyKey = (key: string): key is keyof NotifyPolicy => key in DEFAULT_NOTIFY_POLICY

export function readNotifyPolicy(raw: unknown): NotifyPolicy {
  const out = { ...DEFAULT_NOTIFY_POLICY }
  if (!isRecord(raw)) return out
  for (const key of Object.keys(out)) {
    const v = raw[key]
    if (typeof v === 'boolean' && isNotifyPolicyKey(key)) out[key] = v
  }
  return out
}

export type AutoCompact = {
  controlled: boolean
  share: number
  idleShare: number
  nudge: boolean
  nudgeFirst: number
  nudgeSecond: number | null
}

export const MIN_AUTO_COMPACT_SHARE = 0.2
export const MIN_IDLE_COMPACT_SHARE = 0.1
export const MAX_AUTO_COMPACT_SHARE = 0.95
export const MIN_NUDGE_SHARE = 0.1
export const MAX_NUDGE_SHARE = 0.9
export const MIN_NUDGE_SECOND = 0.15
export const NUDGE_SECOND_GAP = 0.1
export const NUDGE_MARGIN = 0.05
export const COMPACT_GROWTH_TOKENS = 50_000

export const DEFAULT_AUTO_COMPACT: AutoCompact = {
  controlled: true,
  share: 0.65,
  idleShare: 0.4,
  nudge: true,
  nudgeFirst: 0.45,
  nudgeSecond: null,
}

const hundredths = (n: number): number => Math.round(n * 100) / 100

export function nudgeShares(c: Pick<AutoCompact, 'share' | 'nudgeFirst' | 'nudgeSecond'>): {
  first: number
  second: number
} {
  const ceiling = hundredths(c.share - NUDGE_MARGIN)
  const second = hundredths(c.nudgeSecond ?? c.share - NUDGE_SECOND_GAP)
  const held = Math.min(ceiling, Math.max(MIN_NUDGE_SECOND, second))
  return { first: Math.max(MIN_NUDGE_SHARE, Math.min(c.nudgeFirst, hundredths(held - NUDGE_MARGIN))), second: held }
}

export function readAutoCompact(raw: unknown): AutoCompact {
  return settledAutoCompact(readAutoCompactChosen(raw))
}

export function readAutoCompactChosen(raw: unknown): AutoCompact {
  const out = { ...DEFAULT_AUTO_COMPACT }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  if ('controlled' in raw && typeof raw.controlled === 'boolean') out.controlled = raw.controlled
  if ('share' in raw && typeof raw.share === 'number' && Number.isFinite(raw.share))
    out.share = Math.min(MAX_AUTO_COMPACT_SHARE, Math.max(MIN_AUTO_COMPACT_SHARE, raw.share))
  if ('idleShare' in raw && typeof raw.idleShare === 'number' && Number.isFinite(raw.idleShare))
    out.idleShare = Math.min(MAX_AUTO_COMPACT_SHARE, Math.max(MIN_IDLE_COMPACT_SHARE, raw.idleShare))
  if ('nudge' in raw && typeof raw.nudge === 'boolean') out.nudge = raw.nudge
  if ('nudgeFirst' in raw && typeof raw.nudgeFirst === 'number' && Number.isFinite(raw.nudgeFirst))
    out.nudgeFirst = Math.min(MAX_NUDGE_SHARE, Math.max(MIN_NUDGE_SHARE, raw.nudgeFirst))
  if ('nudgeSecond' in raw && typeof raw.nudgeSecond === 'number' && Number.isFinite(raw.nudgeSecond))
    out.nudgeSecond = Math.min(MAX_NUDGE_SHARE, Math.max(MIN_NUDGE_SECOND, raw.nudgeSecond))
  return out
}

export function settledAutoCompact(c: AutoCompact): AutoCompact {
  const nudgeSecond = c.nudgeSecond === null ? null : Math.min(c.nudgeSecond, hundredths(c.share - NUDGE_MARGIN))
  const next = { ...c, nudgeSecond }
  return { ...next, nudgeFirst: nudgeShares(next).first }
}

export const LineHeight = z.enum(['compact', 'normal', 'relaxed'])
export type LineHeight = z.infer<typeof LineHeight>

export const AGENT_DEPTH_MAX = 3

export const UiPreferences = z.object({
  sendWithModifierEnter: z.boolean(),
  themeMode: ThemeMode,
  themeDark: z.string().max(80),
  themeLight: z.string().max(80),
  accent: z.string().max(80).nullable(),
  bodyFont: z.string().max(200),
  codeFont: z.string().max(200),
  lineHeight: LineHeight,
  textSize: z.number().transform(nearestTextSize),
  sessionTools: z.boolean(),
  agentCeiling: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  agentDepth: z.number().int().min(1).max(AGENT_DEPTH_MAX).optional(),
  agentModels: AgentModels.optional(),
  continueAfterLimit: z.boolean().optional(),
  continueOnNetwork: z.boolean().optional(),
  sleepAfterMinutes: z.number().int().positive().nullable().optional(),
  updateAgentClis: z.boolean().optional(),
  foldedGroups: z.array(z.string().max(300)).max(500),
  pages: z.array(z.string().max(80)).max(20).optional(),
  sidebarLayout: z.object({ now: LayoutText, before: LayoutText }).optional(),
  notifyPolicy: z
    .unknown()
    .transform((v) => readNotifyPolicy(v))
    .optional(),
  autoCompact: z
    .unknown()
    .transform((v) => readAutoCompact(v))
    .optional(),
})
export type UiPreferences = z.infer<typeof UiPreferences>

export const UiPreferencesPatch = UiPreferences.partial().extend({
  notifyPolicy: z
    .object({
      approval: z.boolean(),
      error: z.boolean(),
      done: z.boolean(),
      allDone: z.boolean(),
      whenFocused: z.boolean(),
      sound: z.boolean(),
    })
    .partial()
    .optional(),
  autoCompact: z
    .object({
      controlled: z.boolean(),
      share: z.number().min(MIN_AUTO_COMPACT_SHARE).max(MAX_AUTO_COMPACT_SHARE),
      idleShare: z.number().min(MIN_IDLE_COMPACT_SHARE).max(MAX_AUTO_COMPACT_SHARE),
      nudge: z.boolean(),
      nudgeFirst: z.number().min(MIN_NUDGE_SHARE).max(MAX_NUDGE_SHARE),
      nudgeSecond: z.number().min(MIN_NUDGE_SHARE).max(MAX_NUDGE_SHARE).nullable(),
    })
    .partial()
    .optional(),
})
export type UiPreferencesPatch = z.infer<typeof UiPreferencesPatch>

export const HUB_PATH_MAX = 16

export const HubSettingsStamp = z.object({
  at: z.number().nonnegative(),
  host: z.string().min(1).max(64),
  via: z.array(z.string().min(1).max(64)).max(HUB_PATH_MAX).optional(),
})
export type HubSettingsStamp = z.infer<typeof HubSettingsStamp>

export const DEFAULT_AGENT_DEPTH = 1
export const MAX_AGENT_DEPTH = 3

export function autoContinueOf(prefs: Pick<UiPreferences, 'continueAfterLimit' | 'continueOnNetwork'>): { limit: boolean; network: boolean; sign_in: boolean } {
  return { limit: prefs.continueAfterLimit !== false, network: prefs.continueOnNetwork !== false, sign_in: prefs.continueOnNetwork !== false }
}

export const DEFAULT_SLEEP_AFTER_MINUTES = 15

export function sleepAfterOf(prefs: Pick<UiPreferences, 'sleepAfterMinutes'>): number | null {
  return prefs.sleepAfterMinutes === undefined ? DEFAULT_SLEEP_AFTER_MINUTES : prefs.sleepAfterMinutes
}

export function updatesAgentClisOf(prefs: Pick<UiPreferences, 'updateAgentClis'>): boolean {
  return prefs.updateAgentClis !== false
}

export function autoCompactOf(prefs: Pick<UiPreferences, 'autoCompact'>): AutoCompact {
  return prefs.autoCompact ?? DEFAULT_AUTO_COMPACT
}

export function notifyPolicyOf(prefs: Pick<UiPreferences, 'notifyPolicy'>): NotifyPolicy {
  return prefs.notifyPolicy ?? DEFAULT_NOTIFY_POLICY
}

export function agentDepthOf(prefs: Pick<UiPreferences, 'agentDepth'>): number {
  return prefs.agentDepth ?? DEFAULT_AGENT_DEPTH
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  sendWithModifierEnter: false,
  themeMode: 'dark',
  themeDark: 'dark',
  themeLight: 'light',
  accent: null,
  bodyFont: '',
  codeFont: '',
  lineHeight: 'normal',
  textSize: 1,
  sessionTools: true,
  foldedGroups: [],
}

export function parseUiPreferences(raw: unknown): UiPreferences {
  const out: UiPreferences = { ...DEFAULT_UI_PREFERENCES }
  if (!isRecord(raw)) return out
  const record = raw
  for (const [key, field] of Object.entries(UiPreferences.shape)) {
    if (!(key in record)) continue
    const parsed = field.safeParse(record[key])
    if (parsed.success) Object.assign(out, { [key]: parsed.data })
  }
  return out
}
