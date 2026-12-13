export const GRID_GAP = 8

export function wholePixelTracks(n: number): string {
  if (n <= 1) return 'minmax(0, 1fr)'
  const share = `round(down, calc((100% - ${(n - 1) * GRID_GAP}px) / ${n}), 1px)`
  return `repeat(${n - 1}, ${share}) minmax(0, 1fr)`
}
