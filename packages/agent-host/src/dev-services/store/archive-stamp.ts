export const STAMP_AHEAD_WINDOW_MS = 60_000

export function stampAfter(last: number | null, now: number): number {
  return last !== null && last >= now && last - now < STAMP_AHEAD_WINDOW_MS ? last + 1 : now
}
