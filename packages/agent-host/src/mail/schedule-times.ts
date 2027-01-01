import { spanMs } from '../kernel/time-constants.js'

const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]] as const
const DAYS_AHEAD = 366 * 8 + 3
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

export type Repeat = { minutes: number[]; hours: number[]; on(day: Date): boolean }

function fieldValues(text: string, [min, max]: readonly [number, number]): number[] | null {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) return null
    const [, first, last, every] = m
    const from = first === undefined ? min : Number(first)
    const to = first === undefined ? max : last !== undefined ? Number(last) : every !== undefined ? max : from
    const step = Number(every ?? 1)
    if (from < min || to > max || from > to || step < 1) return null
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return [...out].sort((a, b) => a - b)
}

export function repeatOf(text: string): Repeat | null {
  const parts = text.trim().split(/\s+/)
  if (parts.length !== FIELDS.length) return null
  const [minutes, hours, days, months, weekdays] = FIELDS.map((bounds, i) => fieldValues(parts[i] ?? '', bounds))
  if (!minutes || !hours || !days || !months || !weekdays) return null
  const either = !parts[2]?.startsWith('*') && !parts[4]?.startsWith('*')
  const inWeek = (d: Date) => weekdays.some((w) => w % 7 === d.getDay())
  return {
    minutes,
    hours,
    on: (d) => months.includes(d.getMonth() + 1) && (either ? days.includes(d.getDate()) || inWeek(d) : days.includes(d.getDate()) && inWeek(d)),
  }
}

export function readZoneAgain(): void {
  if (process.env.TZ === undefined) delete process.env.TZ
}

export function nextOf(repeat: Repeat, after: number): number | null {
  const from = new Date(after)
  for (let n = 0; n < DAYS_AHEAD; n++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n)
    if (!repeat.on(day)) continue
    for (const hour of repeat.hours) {
      for (const minute of repeat.minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
        if (at > after) return at
      }
    }
  }
  return null
}

export function momentOf(text: string, now: number): number | null {
  const span = spanMs(text)
  if (span !== null) return Number.isNaN(new Date(now + span).getTime()) ? null : now + span
  const m = /^\s*(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)\s*$/.exec(text)
  if (!m) return null
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = m.slice(1).map(Number)
  const at = new Date(year, month - 1, day, hour, minute)
  return hour < 24 && minute < 60 && at.getMonth() === month - 1 && at.getDate() === day ? at.getTime() : null
}

export const momentText = (at: number): string => new Date(at).toLocaleString('sv-SE').slice(0, 16)

export function momentWords(at: number, now: number): string {
  const d = new Date(at)
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' as const }
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year })} at ${momentText(at).slice(11)}`
}

export function repeatWords(text: string): string {
  const [minute = '', hour = '', day, month, weekday = ''] = text.trim().split(/\s+/)
  const plain = /^\d\d?$/
  if (day !== '*' || month !== '*' || !plain.test(minute)) return text
  const past = `:${minute.padStart(2, '0')}`
  if (hour === '*' && weekday === '*') return past === ':00' ? 'Every hour' : `Every hour at ${past}`
  if (!plain.test(hour)) return text
  const on = weekday === '*' ? 'Every day' : weekday === '1-5' ? 'Weekdays' : plain.test(weekday) ? `Every ${DAYS[Number(weekday) % 7]}` : null
  return on === null ? text : `${on} at ${hour.padStart(2, '0')}${past}`
}
