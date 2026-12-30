import type { LimitResets, UsageHistoryReadings, UsageProvider, UsageSnapshot, UsageWindow } from '@cc/protocol/client'
import { formatDay, formatDuration } from '../../app/format.js'

export function weeklyWindow(windows: readonly UsageWindow[]): UsageWindow | null {
  const weekly = windows.filter(isWeekly)
  if (weekly.length === 0) return null
  const primary = weekly.find((w) => w.primary)
  if (primary) return primary
  return weekly.reduce((a, b) => (b.percent > a.percent ? b : a))
}

export function barWindow(windows: readonly UsageWindow[]): UsageWindow | null {
  const weekly = weeklyWindow(windows)
  if (weekly) return weekly
  const resets = (w: UsageWindow) => (w.resetsAt ? Date.parse(w.resetsAt) : NaN)
  return windows.reduce<UsageWindow | null>((a, b) => (!a || resets(b) > resets(a) || (Number.isNaN(resets(a)) && !Number.isNaN(resets(b))) ? b : a), null)
}

export type BarPick = { window: UsageWindow; provider: UsageProvider | null }

export function snapshotBarWindow(usage: Pick<UsageSnapshot, 'windows' | 'providers'>): BarPick | null {
  const own = barWindow(usage.windows)
  if (own) return { window: own, provider: null }
  return (usage.providers ?? []).reduce<BarPick | null>((most, provider) => {
    const w = barWindow(provider.windows)
    return w && (!most || w.percent > most.window.percent) ? { window: w, provider } : most
  }, null)
}

export function providerReasons(usage: Pick<UsageSnapshot, 'providers'> | null | undefined, signedOut = false): { id: string; reason: string }[] {
  if (signedOut) return []
  return (usage?.providers ?? []).flatMap((p) => (p.reason ? [{ id: p.id, reason: p.reason }] : []))
}

export function isWeekly(w: UsageWindow): boolean {
  return w.id.startsWith('weekly') || w.id.endsWith(':weekly') || /\bweekly\b/i.test(w.label) || /^\d+\s*w$/i.test(w.label.trim())
}

export function resetText(resetsAt: string | null, now: number): string {
  if (!resetsAt) return 'reset time unknown'
  const ms = new Date(resetsAt).getTime() - now
  if (!Number.isFinite(ms)) return 'reset time unknown'
  if (ms <= 0) return 'resets soon'
  return `resets in ${formatDuration(ms, { coarse: true })}`
}

export function limitResetsText({ left, nextExpiresAt }: LimitResets, now: number): string {
  if (left === 0) return 'No limit resets left'
  const count = `${left} limit reset${left === 1 ? '' : 's'} left`
  return nextExpiresAt ? `${count} · ${left === 1 ? 'expires' : 'next expires'} ${formatDay(Date.parse(nextExpiresAt), now)}` : count
}

export function usageTone(percent: number): string {
  return percent >= 90 ? 'text-ink-signal' : percent >= 70 ? 'text-ink' : 'text-ink-muted'
}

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
