export const PATH_MIME = 'application/x-cc-path'

export function setDragPath(dt: DataTransfer, path: string): void {
  dt.setData(PATH_MIME, path)
  dt.setData('text/plain', path)
  dt.effectAllowed = 'copyMove'
}

export function readDragPath(dt: DataTransfer): string | null {
  const path = dt.getData(PATH_MIME)
  return path || null
}

export function hasDragPath(dt: DataTransfer): boolean {
  return [...dt.types].includes(PATH_MIME)
}

export function hasDragFiles(dt: DataTransfer): boolean {
  return isOsFileDrag([...dt.types])
}

export const INTERNAL_DRAG_MIME = 'application/x-cc-internal'

const INTERNAL_PREFIX = 'application/x-cc-'

export function markInternalDrags(win: Window): () => void {
  const mark = (e: DragEvent) => e.dataTransfer?.setData(INTERNAL_DRAG_MIME, '1')
  const opts = { capture: true } as const
  win.addEventListener('dragstart', mark, opts)
  return () => win.removeEventListener('dragstart', mark, opts)
}

export function isInternalDrag(types: readonly string[]): boolean {
  return types.some((t) => t.startsWith(INTERNAL_PREFIX))
}

export function isOsFileDrag(types: readonly string[]): boolean {
  return types.includes('Files') && !isInternalDrag(types)
}

export function appendPath(text: string, path: string): string {
  const mention = `@${path}`
  if (!text) return `${mention} `
  return /\s$/.test(text) ? `${text}${mention} ` : `${text} ${mention} `
}

export function isFileDrag(types: readonly string[]): boolean {
  return types.includes(PATH_MIME) || isOsFileDrag(types)
}
