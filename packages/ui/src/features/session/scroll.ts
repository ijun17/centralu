const BOTTOM_SLACK = 80

export const MOVED_UP_SLACK = 4

export type ScrollPos = { scrollTop: number; scrollHeight: number; clientHeight: number }

export const distanceFromBottom = (p: ScrollPos): number => p.scrollHeight - p.scrollTop - p.clientHeight

export const isAtBottom = (p: ScrollPos): boolean => distanceFromBottom(p) < BOTTOM_SLACK

export const isAtEnd = (p: ScrollPos): boolean => distanceFromBottom(p) <= 1

export const INPUT_GRACE_MS = 500

export const isScrollUpKey = (e: { key: string; shiftKey: boolean }): boolean =>
  e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home' || (e.key === ' ' && e.shiftKey)

export type End = ReturnType<typeof trackEnd>

export function trackEnd() {
  let left: { top: number; gap: number; until: number } | null = null
  const leftAt = (p: ScrollPos, until: number) => {
    left = { top: p.scrollTop, gap: distanceFromBottom(p), until }
  }
  const graceEnd = () => performance.now() + INPUT_GRACE_MS
  const place = (): 'end' | 'leaving' | 'away' => {
    if (left && performance.now() >= left.until) left = null
    if (!left) return 'end'
    return left.until === Infinity ? 'away' : 'leaving'
  }
  return {
    place,
    leave(p: ScrollPos, lastTop: number) {
      if (p.scrollTop === 0 || place() === 'away') return
      if (p.scrollTop < lastTop && !isAtEnd(p)) leftAt(p, Infinity)
      else if (left) left.until = graceEnd()
      else leftAt(p, graceEnd())
    },
    scrolled(p: ScrollPos, lastTop: number, landing: boolean) {
      if (!left) {
        if (p.scrollTop < lastTop - MOVED_UP_SLACK && !isAtBottom(p)) leftAt(p, Infinity)
        return
      }
      const gap = distanceFromBottom(p)
      const up = left.top - p.scrollTop
      if (left.until !== Infinity) {
        if (up > 0 && gap - left.gap >= 1) leftAt(p, Infinity)
        else if (up <= 0 || up >= 1) leftAt(p, left.until)
      } else if (!landing && up < 0 && (isAtEnd(p) || (isAtBottom(p) && gap < left.gap))) left = null
      else leftAt(p, !landing && up > 0 && isAtEnd(p) ? graceEnd() : Infinity)
    },
    shrunk(p: ScrollPos) {
      if (place() === 'away' && isAtEnd(p)) leftAt(p, graceEnd())
    },
    settle(p: ScrollPos | null, atEnd: boolean) {
      if (atEnd || !p) left = null
      else leftAt(p, Infinity)
    },
  }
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
