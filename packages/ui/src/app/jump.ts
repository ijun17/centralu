import { createListeners } from '@cc/common'
import { useSyncExternalStore } from 'react'

export type ViewerJump = { path: string; line: number; at: number }

let current: ViewerJump | null = null
let seq = 0
const listeners = createListeners((e) => console.error('A viewer-jump listener threw', e))
const notify = () => listeners.emit()

export function requestViewerJump(path: string, line: number): void {
  current = { path, line, at: ++seq }
  notify()
}

export function currentViewerJump(): ViewerJump | null {
  return current
}

export function clearViewerJump(): void {
  if (!current) return
  current = null
  notify()
}

const subscribe = (listener: () => void) => listeners.add(listener)

function snapshot(): ViewerJump | null {
  return current
}

export function useViewerJump(): ViewerJump | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
