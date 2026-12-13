import { createListeners } from '@cc/common'
import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

export const LEAVE_GRACE_MS = 150

export function watchDrags(win: EventTarget, set: (dragging: boolean) => void): () => void {
  let leaving: ReturnType<typeof setTimeout> | undefined
  let ending: ReturnType<typeof setTimeout> | undefined
  const quiet = () => {
    clearTimeout(leaving)
    clearTimeout(ending)
  }
  const on = () => {
    quiet()
    set(true)
  }
  const end = () => {
    quiet()
    ending = setTimeout(() => set(false), 0)
  }
  const leave = (e: Event) => {
    if ((e as DragEvent).relatedTarget) return
    clearTimeout(leaving)
    leaving = setTimeout(() => set(false), LEAVE_GRACE_MS)
  }
  const move = (e: Event) => {
    const m = e as MouseEvent
    if (m.buttons === 0 && (m.movementX || m.movementY)) {
      quiet()
      set(false)
    }
  }
  const listeners: [string, (e: Event) => void][] = [
    ['dragstart', on],
    ['dragenter', on],
    ['dragover', on],
    ['drop', end],
    ['dragend', end],
    ['dragleave', leave],
    ['mousemove', move],
  ]
  const capture = { capture: true } as const
  for (const [type, fn] of listeners) win.addEventListener(type, fn, capture)
  return () => {
    quiet()
    for (const [type, fn] of listeners) win.removeEventListener(type, fn, capture)
  }
}

let dragging = false
const dragListeners = createListeners((e) => console.error('A drag listener threw', e))
let watching = false

function subscribeDrag(listener: () => void): () => void {
  if (!watching && typeof window !== 'undefined') {
    watching = true
    watchDrags(window, (now) => {
      if (dragging === now) return
      dragging = now
      dragListeners.emit()
    })
  }
  return dragListeners.add(listener)
}

const draggingNow = () => dragging

function useAnyDrag(): boolean {
  return useSyncExternalStore(subscribeDrag, draggingNow, draggingNow)
}

const hosts = new Map<string, HTMLElement>()
const hostListeners = createListeners((e) => console.error('A shield-host listener threw', e))
const hostsChanged = () => hostListeners.emit()

export function registerShieldHost(key: string, el: HTMLElement): () => void {
  hosts.set(key, el)
  hostsChanged()
  return () => {
    if (hosts.get(key) !== el) return
    hosts.delete(key)
    hostsChanged()
  }
}

const subscribeHosts = (listener: () => void) => hostListeners.add(listener)

export function DragShield({ viewKey, dimmed }: { viewKey: string; dimmed: boolean }) {
  const active = useAnyDrag()
  const host = useSyncExternalStore(
    subscribeHosts,
    () => hosts.get(viewKey) ?? null,
    () => null,
  )
  if (!active || !host) return null
  return createPortal(
    <div
      aria-hidden
      className={`absolute inset-0 z-10 ${dimmed ? 'bg-surface-floor/60' : ''}`}
      data-testid="app-drag-shield"
      data-dimmed={dimmed || undefined}
    />,
    host,
  )
}
