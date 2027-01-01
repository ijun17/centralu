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

const PLAIN = /^\d\d?$/
const atHour = (hour: string, minute: string) => `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`

function timeWords(minute: string, hour: string): string | null {
  const plain = PLAIN.test(minute)
  if (plain && PLAIN.test(hour)) return `at ${atHour(hour, minute)}`
  const n = minute === '*' ? 1 : Number(/^\*\/(\d\d?)$/.exec(minute)?.[1])
  const often = plain ? 'hour' : n === 1 ? 'minute' : n < 60 && 60 % n === 0 ? `${n} minutes` : null
  const [, first, last] = /^(\d\d?)-(\d\d?)$/.exec(hour) ?? []
  if (often === null || (hour !== '*' && !(Number(first) < Number(last)))) return null
  if (first && last) return `Every ${often} from ${atHour(first, plain ? minute : '0')} to ${atHour(last, plain ? minute : '59')}`
  return `Every ${often}${plain && Number(minute) > 0 ? ` at :${minute.padStart(2, '0')}` : ''}`
}

function dayWords(day: string, weekday: string): string | null {
  if (PLAIN.test(day) && Number(day) <= 28 && weekday === '*') return `Day ${Number(day)} of every month`
  if (day !== '*') return null
  if (weekday === '*') return 'Every day'
  if (weekday === '1-5') return 'Weekdays'
  return /^\d(,\d)*$/.test(weekday) ? `Every ${[...new Set(weekday.split(',').map((d) => DAYS[Number(d) % 7]))].join(', ').replace(/, (\w+)$/, ' and $1')}` : null
}

export function repeatWords(text: string): string {
  const [minute = '', hour = '', day = '', month, weekday = ''] = text.trim().split(/\s+/)
  const [time, days] = [timeWords(minute, hour), dayWords(day, weekday)]
  if (time === null || days === null || month !== '*') return text
  if (time.startsWith('at')) return `${days} ${time}`
  return days === 'Every day' ? time : `${time}, ${days.charAt(0).toLowerCase()}${days.slice(1)}`
}
