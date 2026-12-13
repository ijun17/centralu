const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const two = (n: number): string => String(n).padStart(2, '0')

export function formatClock(at: number | Date, opts: { seconds?: boolean } = {}): string {
  const d = new Date(at)
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
  return opts.seconds ? `${hm}:${two(d.getSeconds())}` : hm
}

export function formatWhen(at: number | Date, now: number | Date = Date.now()): string {
  const d = new Date(at)
  const n = new Date(now)
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  return today ? formatClock(d) : `${formatDay(d, n)}, ${formatClock(d)}`
}

export function formatDay(at: number | Date, now: number | Date = Date.now()): string {
  const d = new Date(at)
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${day}, ${d.getFullYear()}`
}
