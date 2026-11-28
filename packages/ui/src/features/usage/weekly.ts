import type { UsageHistoryReadings, UsageProvider, UsageSnapshot, UsageWindow } from '@cc/protocol/client'
import { formatDuration } from '../../app/format.js'

/**
 * The weekly window the top-bar donut draws, by id or name, as tools name them differently (measured): claude
 * `weekly_all` / `weekly_scoped`, codex `secondary` labelled `1w`, or model-group `<group>:weekly` labelled `Weekly`.
 * When an adapter marks a weekly window as `primary`, prefer it; otherwise pick the fullest weekly window.
 * None found: null, and the donut says unknown.
 */
export function weeklyWindow(windows: readonly UsageWindow[]): UsageWindow | null {
  const weekly = windows.filter(isWeekly)
  if (weekly.length === 0) return null
  const primary = weekly.find((w) => w.primary)
  if (primary) return primary
  // The fullest: a full per-model weekly must not hide behind a roomy account-wide one. Its name is in the tooltip
  return weekly.reduce((a, b) => (b.percent > a.percent ? b : a))
}

/**
 * The window the top bar draws: the weekly one, else the tool's longest, since a tool whose plan has no weekly window
 * (Cursor's resets with its billing cycle) would otherwise always look unknown. A window carries no length, so the longest
 * is the one that resets last; among equals, or with no reset said, the first the tool lists
 */
export function barWindow(windows: readonly UsageWindow[]): UsageWindow | null {
  const weekly = weeklyWindow(windows)
  if (weekly) return weekly
  const resets = (w: UsageWindow) => (w.resetsAt ? Date.parse(w.resetsAt) : NaN)
  return windows.reduce<UsageWindow | null>((a, b) => (!a || resets(b) > resets(a) || (Number.isNaN(resets(a)) && !Number.isNaN(resets(b))) ? b : a), null)
}

/** The window the top bar draws for a tool, and the provider whose it is when it is not the tool's own */
export type BarPick = { window: UsageWindow; provider: UsageProvider | null }

/**
 * The tool's own bar window when it has windows; otherwise the most constraining of its providers' (#2462, owner's Q1): the
 * highest percent among each provider's bar window, the first listed among equals. One rule for every tool
 */
export function snapshotBarWindow(usage: Pick<UsageSnapshot, 'windows' | 'providers'>): BarPick | null {
  const own = barWindow(usage.windows)
  if (own) return { window: own, provider: null }
  return (usage.providers ?? []).reduce<BarPick | null>((most, provider) => {
    const w = barWindow(provider.windows)
    return w && (!most || w.percent > most.window.percent) ? { window: w, provider } : most
  }, null)
}

/** No limit of the tool's own, only those of the providers it is signed in to (#2462) */
export function onlyProviderLimits(usage: Pick<UsageSnapshot, 'windows' | 'providers'> | null): boolean {
  return usage !== null && usage.windows.length === 0 && usage.providers !== undefined
}

/** The providers whose limits could not be read, each with why */
export function providerReasons(usage: Pick<UsageSnapshot, 'providers'> | null | undefined): { id: string; reason: string }[] {
  return (usage?.providers ?? []).flatMap((p) => (p.reason ? [{ id: p.id, reason: p.reason }] : []))
}

export function isWeekly(w: UsageWindow): boolean {
  return w.id.startsWith('weekly') || w.id.endsWith(':weekly') || /\bweekly\b/i.test(w.label) || /^\d+\s*w$/i.test(w.label.trim())
}

/** When a window resets, as time remaining: how much is left matters more than the moment */
export function resetText(resetsAt: string | null, now: number): string {
  if (!resetsAt) return 'reset time unknown'
  const ms = new Date(resetsAt).getTime() - now
  if (!Number.isFinite(ms)) return 'reset time unknown'
  if (ms <= 0) return 'resets soon'
  return `resets in ${formatDuration(ms, { coarse: true })}`
}

/** How full, as brightness (docs/themes.md "The urgency order") */
export function usageTone(percent: number): string {
  return percent >= 90 ? 'text-ink-signal' : percent >= 70 ? 'text-ink' : 'text-ink-muted'
}

/**
 * The stored series of the window the top bar draws, the weekly one or else the longest (`barWindow` on each latest
 * point), of the account read last, so a changed account shows. When the live panel already chose a representative
 * window (`preferredWindowId`), match it so the history line tracks the same window as the top-bar donut.
 */
export function barSeries(readings: readonly UsageHistoryReadings[], preferredWindowId?: string | null): UsageHistoryReadings | null {
  const live = readings.flatMap((s) => {
    const point = s.points[s.points.length - 1]
    return point ? [{ s, point }] : []
  })
  const newest = live.reduce<(typeof live)[number] | null>((a, x) => (!a || Date.parse(x.point.at) > Date.parse(a.point.at) ? x : a), null)
  if (!newest) return null
  const ofAccount = live.filter((x) => x.s.account === newest.s.account)
  if (preferredWindowId) {
    const matched = ofAccount.find((x) => x.s.window === preferredWindowId)
    if (matched) return matched.s
  }
  const windows = ofAccount.map(({ s, point }) => ({ id: s.window, label: s.label, percent: point.percent, resetsAt: point.resetsAt, scope: s.scope }))
  const picked = barWindow(windows)
  return picked ? (ofAccount[windows.indexOf(picked)]?.s ?? null) : null
}
