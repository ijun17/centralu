import { INTERNAL_DRAG_MIME, markPictureDrag } from '@cc/protocol/client'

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

const INTERNAL_PREFIX = 'application/x-cc-'

let startedHere = false

export function markInternalDrags(win: Window): () => void {
  const start = (e: DragEvent) => {
    startedHere = true
    markPictureDrag(e, INTERNAL_DRAG_MIME)
  }
  const end = () => {
    startedHere = false
  }
  const move = (e: MouseEvent) => {
    if (e.buttons === 0 && (e.movementX || e.movementY)) end()
  }
  const opts = { capture: true } as const
  win.addEventListener('dragstart', start, opts)
  win.addEventListener('dragend', end, opts)
  win.addEventListener('mousemove', move, opts)
  return () => {
    win.removeEventListener('dragstart', start, opts)
    win.removeEventListener('dragend', end, opts)
    win.removeEventListener('mousemove', move, opts)
  }
}

export function isInternalDrag(types: readonly string[]): boolean {
  return startedHere || types.some((t) => t.startsWith(INTERNAL_PREFIX))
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
