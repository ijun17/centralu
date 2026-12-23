const BOTTOM_SLACK = 80

export const MOVED_UP_SLACK = 4

export type ScrollPos = { scrollTop: number; scrollHeight: number; clientHeight: number }

export const distanceFromBottom = (p: ScrollPos): number => p.scrollHeight - p.scrollTop - p.clientHeight

export const isAtBottom = (p: ScrollPos): boolean => distanceFromBottom(p) < BOTTOM_SLACK

export const isAtEnd = (p: ScrollPos): boolean => distanceFromBottom(p) <= 1

export type FollowDecision = 'follow' | 'release' | 'ignore'

export function decideFollow(p: {
  sticking: boolean
  scrollTop: number
  lastTop: number
  touched: boolean
}): FollowDecision {
  if (!p.sticking) return 'ignore'
  if (p.touched && p.scrollTop < p.lastTop - MOVED_UP_SLACK) return 'release'
  return 'follow'
}

export const INPUT_GRACE_MS = 500

export const personIsScrolling = (p: { now: number; lastInputAt: number; held: boolean }): boolean =>
  p.held || p.now - p.lastInputAt < INPUT_GRACE_MS

export const isScrollUpKey = (e: { key: string; shiftKey: boolean }): boolean =>
  e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home' || (e.key === ' ' && e.shiftKey)

export function stickAfterScroll(p: {
  sticking: boolean
  lastTop: number
  pos: ScrollPos
}): { sticking: boolean; lastTop: number } {
  const top = p.pos.scrollTop
  if (isAtBottom(p.pos)) {
    return { sticking: true, lastTop: p.sticking && !isAtEnd(p.pos) ? Math.max(p.lastTop, top) : top }
  }
  if (p.sticking && top >= p.lastTop - MOVED_UP_SLACK) return { sticking: true, lastTop: Math.max(p.lastTop, top) }
  return { sticking: false, lastTop: top }
}

export type ScrollWriter = { scrollTop: number; scrollTo(options: ScrollToOptions): void }

export function writeScroll(
  el: ScrollWriter,
  offset: number,
  options: { adjustments?: number; behavior?: ScrollBehavior },
  sticking = false,
): void {
  if (options.adjustments && sticking) return
  const top = options.adjustments ? el.scrollTop + options.adjustments : offset
  el.scrollTo({ top, behavior: options.behavior })
}

export const shouldFollowAgain = (p: ScrollPos): boolean => distanceFromBottom(p) <= BOTTOM_SLACK

export type Measured = { index: number; start: number; end: number }

export function anchorAt(
  scrollTop: number,
  measurements: readonly Measured[],
  items: readonly { seq: number }[],
): { seq: number; offset: number } | null {
  let lo = 0
  let hi = measurements.length - 1
  let hit: Measured | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const m = measurements[mid]!
    if (m.end > scrollTop) {
      hit = m
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  const seq = hit ? items[hit.index]?.seq : undefined
  return seq === undefined ? null : { seq, offset: scrollTop - hit!.start }
}

export function rowKeys(items: readonly { seq: number }[]): (number | string)[] {
  const seen = new Set<number>()
  return items.map((it, i) => {
    if (!seen.has(it.seq)) {
      seen.add(it.seq)
      return it.seq
    }
    return `${it.seq}@${i}`
  })
}

export function forgetUnlistedSizes(sizes: Map<unknown, number>, keys: readonly unknown[]): void {
  if (sizes.size <= keys.length) return
  const listed = new Set(keys)
  for (const key of sizes.keys()) if (!listed.has(key)) sizes.delete(key)
}

export type LaidOutRow = { index: number; top: number; height: number }

export function laidOutAsMeasured(rows: readonly LaidOutRow[], index: number, start: number): boolean {
  const above = rows.filter((r) => r.index <= index).sort((a, b) => a.index - b.index)
  const target = above[above.length - 1]
  if (!target || target.index !== index || Math.abs(target.top - start) > 1) return false
  for (let k = 0; k + 1 < above.length; k++) {
    const row = above[k]!
    const next = above[k + 1]!
    if (next.index !== row.index + 1) continue
    if (Math.abs(row.top + row.height - next.top) > 1) return false
  }
  return true
}
