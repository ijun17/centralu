import { formatClock, formatDay, formatWhen } from '@cc/core'

export { formatClock, formatDay, formatWhen }

function scaled(n: number, base: number, units: readonly string[]): string {
  const round = (v: number) => (v < 100 ? Math.round(v * 10) / 10 : Math.round(v))
  let value = Math.max(0, Number.isFinite(n) ? n : 0)
  let i = 0
  while (i < units.length - 1 && round(value) >= base) {
    value /= base
    i++
  }
  return `${i === 0 ? Math.round(value) : round(value)}${units[i]}`
}

const BYTE_UNITS = [' B', ' KB', ' MB', ' GB', ' TB'] as const
const COUNT_UNITS = ['', 'k', 'M', 'B'] as const

export const formatBytes = (n: number): string => scaled(n, 1024, BYTE_UNITS)

export const formatCount = (n: number): string => scaled(n, 1000, COUNT_UNITS)

export const formatChangedCount = (n: number, more?: boolean): string =>
  more ? `${formatCount(n)}+` : String(n)

export function formatDuration(ms: number, { coarse = false }: { coarse?: boolean } = {}): string {
  const total = Math.max(0, Number.isFinite(ms) ? ms : 0)
  if (!coarse && total < 1000) return `${Math.floor(total)}ms`
  if (!coarse && total < 10_000) return `${Math.floor(total / 100) / 10}s`
  const s = Math.floor(total / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (!coarse && s < 600) return `${m}m ${s % 60}s`
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.floor(m / 1440)}d ${Math.floor(m / 60) % 24}h`
}

const CLOCK_TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })

export function formatSaidAt(at: number): string {
  const d = new Date(at)
  return CLOCK_TIME.format(Date.UTC(2000, 0, 1, d.getHours(), d.getMinutes()))
}

const LONG_DAY = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})

export function formatDayLong(at: number): string {
  const d = new Date(at)
  return LONG_DAY.format(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
}

export function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export function formatReadAt(at: number, now: number): string {
  const time = formatSaidAt(at)
  if (dayKey(at) === dayKey(now)) return time
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  const day = new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
  return `${day}, ${time}`
}

export const pathText = (path: string): string => path.normalize('NFC')
