/** A window's percent used as the panel draws it: a vendor's figure can run past either end, and a ring cannot */
export function usedPercent(percent: number): number {
  return Math.max(0, Math.min(100, percent))
}
