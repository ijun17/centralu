export function bytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  const shown = (v: number): string => (v < 9.95 ? v.toFixed(1) : String(Math.round(v)))
  let value = bytes / 1024
  let unit = 0
  while (unit < units.length - 1 && Number(shown(value)) >= 1024) {
    value /= 1024
    unit++
  }
  return `${shown(value)} ${units[unit]}`
}
