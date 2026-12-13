export type ErrorKind = 'overloaded' | 'usage limit' | 'network' | 'refused' | 'other'

const USAGE_LIMIT = /usage limit|rate.?limit|\b429\b|quota|limit reached|hit your limit/i
const OVERLOADED = /overload|\b529\b|\b503\b|capacity|temporarily unavailable/i
const REFUSED = /refus|denied|not allowed|forbidden|\b403\b|permission/i

export function isPlanLimit(message: string): boolean {
  return PLAN_LIMIT.test(message)
}

const PLAN_LIMIT = /hit your (?:\w+ ){0,2}limit\b|Claude AI usage limit reached/i

export function planLimitResetAt(message: string, now: number): number | undefined {
  const m = RESET_WORDS.exec(message)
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

export function errorKind(message: string): ErrorKind {
  if (USAGE_LIMIT.test(message)) return 'usage limit'
  if (OVERLOADED.test(message)) return 'overloaded'
  if (isNetworkFailure(message)) return 'network'
  if (REFUSED.test(message)) return 'refused'
  return 'other'
}

export function errorKindWord(message: string): string {
  return errorKind(message).replace(' ', '_')
}

const NETWORK_WORDS = [
  /\b(ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b/,
  /API Error: (No response from API|Can't reach the API server|Connection (refused|lost|reset|error|dropped)|Request timed out|No internet route|fetch failed|Unable to connect to API(?!: SSL))/i,
  /computer (went to sleep|was asleep)/i,
  /stream disconnected before completion/i,
  /failed to lookup address information/i,
  /Connection failed: error sending request/i,
  /waiting for network/i,
]

export function failureSentence(message: string): string {
  return (message.split(/(?:^|[.\s])stderr:/)[0] ?? '').trim()
}

export function isNetworkFailure(message: string): boolean {
  const sentence = failureSentence(message)
  return NETWORK_WORDS.some((w) => w.test(sentence))
}
