import { z } from 'zod'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'

const UsageLimit = z.object({ reason: z.literal('usage_limit'), resumeAt: z.string().optional(), credits: z.literal(true).optional() })
export type UsageLimit = z.infer<typeof UsageLimit>

export const usageLimitOf = (data: unknown): UsageLimit | null => UsageLimit.safeParse(data).data ?? null

export function usageLimit(words: string, spent: boolean): UsageLimit {
  const at = resetInWords(words, Date.now())
  return { reason: 'usage_limit', ...(at !== undefined ? { resumeAt: new Date(at).toISOString() } : spent ? { credits: true } : {}) }
}

const PLAN_LIMIT = /hit your (?:\w+ ){0,2}limit\b|Claude AI usage limit reached/i

export const saysPlanLimit = (words: string): boolean => PLAN_LIMIT.test(words)

export function resetInWords(words: string, now: number): number | undefined {
  const wait = waitInWords(words)
  if (wait !== undefined) return now + wait
  const m = RESET_WORDS.exec(words)
  if (!m) return undefined
  const [, month, day, year, hour, minute, half] = m
  if (Number(hour) < 1 || Number(hour) > 12 || Number(minute ?? 0) > 59) return undefined
  const h = (Number(hour) % 12) + (half?.toLowerCase() === 'p' ? 12 : 0)
  const min = Number(minute ?? 0)
  if (month && day && year) {
    const mi = MONTHS.indexOf(month.slice(0, 3).toLowerCase())
    if (mi < 0) return undefined
    return new Date(Number(year), mi, Number(day), h, min).getTime()
  }
  const at = new Date(now)
  at.setHours(h, min, 0, 0)
  if (at.getTime() <= now - 60_000) at.setDate(at.getDate() + 1)
  return at.getTime()
}

const RESET_WORDS = /(?:try again at|resets(?: at)?)\s+(?:([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export function waitInWords(words: string): number | undefined {
  const [, days, hours, minutes] = WAIT_WORDS.exec(words) ?? []
  const wait = Number(days ?? 0) * DAY_MS + Number(hours ?? 0) * HOUR_MS + Number(minutes ?? 0) * MINUTE_MS
  return wait > 0 ? wait : undefined
}

const WAIT_WORDS = /(?:resets?|retry|try again)\s+(?:in|after)\s+(?:(\d+)\s*d(?:ays?)?(?![a-z])[\s,]*)?(?:(\d+)\s*h(?:(?:ou)?rs?)?(?![a-z])[\s,]*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?(?![a-z]))?/i
