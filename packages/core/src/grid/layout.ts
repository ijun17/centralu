export const MIN_PANEL_W = 380

export const MAX_PANEL_H = MIN_PANEL_W * 4

export function rowsFor(count: number, cols: number): number {
  if (count <= 0) return 0
  return Math.ceil(count / Math.max(1, cols))
}

export function columnsFor(width: number, height: number, count: number): number {
  if (count <= 1) return 1
  const widest = Math.min(count, Math.max(1, Math.floor(width / MIN_PANEL_W)))
  const minRows = Math.floor(height / MAX_PANEL_H) + 1

  let best = 0
  let fewest = Infinity
  for (let cols = 1; cols <= widest; cols++) {
    const rows = rowsFor(count, cols)
    if (rows < minRows || rows > Math.max(cols, minRows)) continue
    if (cols * rows < fewest) {
      fewest = cols * rows
      best = cols
    }
  }
  return best || widest
}

export function addPanel(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id]
}

export function removePanel(ids: readonly string[], id: string): string[] {
  return ids.filter((x) => x !== id)
}

export function visiblePanels(ids: readonly string[], known: ReadonlySet<string>): string[] {
  return ids.filter((id) => known.has(id))
}
