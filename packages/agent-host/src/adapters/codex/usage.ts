import type { LimitResets, UsageSnapshot, UsageWindow } from '@cc/protocol'
import { asObj, filled, finite, isObj } from '../../kernel/json-value.js'
import { usedPercent } from '../usage-percent.js'


export function windowLengthLabel(mins: number | null): string {
  if (mins === null) return 'Limit'
  if (mins >= 10080) return `${Math.round(mins / 10080)}w`
  if (mins >= 1440) return `${Math.round(mins / 1440)}d`
  return `${Math.round(mins / 60)}h`
}

const isoTime = (seconds: number): string => new Date(seconds * 1000).toISOString()

function toWindow(id: string, raw: unknown): UsageWindow | null {
  const w = (raw ?? {}) as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown }
  const percent = finite(w.usedPercent) ?? null
  if (percent === null) return null
  const mins = finite(w.windowDurationMins) ?? null
  const resets = finite(w.resetsAt) ?? null
  return {
    id,
    label: windowLengthLabel(mins),
    percent: usedPercent(percent),
    resetsAt: resets === null ? null : isoTime(resets),
    scope: null,
  }
}

function toLimitResets(raw: unknown): LimitResets | null {
  const summary = asObj(raw)
  const left = finite(summary.availableCount) ?? null
  if (left === null) return null
  const credits = Array.isArray(summary.credits) ? summary.credits.filter(isObj) : []
  const expiries = credits.flatMap((c) => (c.status === 'available' ? (finite(c.expiresAt) ?? []) : []))
  return { left, nextExpiresAt: expiries.length > 0 ? isoTime(Math.min(...expiries)) : null }
}

export function toSnapshot(rateLimits: unknown, usage: unknown): UsageSnapshot {
  const rl = (rateLimits ?? {}) as { rateLimits?: Record<string, unknown>; rateLimitResetCredits?: unknown }
  const snap = (rl.rateLimits ?? {}) as Record<string, unknown>

  const windows = (['primary', 'secondary'] as const)
    .map((k) => toWindow(k, snap[k]))
    .filter((w): w is UsageWindow => w !== null)

  const u = (usage ?? {}) as { dailyUsageBuckets?: unknown }
  const buckets = Array.isArray(u.dailyUsageBuckets) ? u.dailyUsageBuckets : []
  const daily: { date: string; tokens: number }[] = []
  for (const b of buckets) {
    const row = (b ?? {}) as { startDate?: unknown; tokens?: unknown }
    const date = filled(row.startDate)
    const tokens = finite(row.tokens) ?? null
    if (date && tokens !== null) daily.push({ date, tokens })
  }

  const limitResets = toLimitResets(rl.rateLimitResetCredits)
  return { plan: filled(snap.planType), windows, daily, ...(limitResets ? { limitResets } : {}) }
}
