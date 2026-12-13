import { useEffect } from 'react'
import type { Platform } from '@cc/platform/ports'
import { markScrolling } from '../components/scrollShown.js'
import { isOsFileDrag, markInternalDrags } from '../features/files/dragPath.js'
import { startMemoryProbe } from './memoryProbe.js'

/** What the window listens for across every screen, installed once by `App`: drags and drops, scrolls, and the host's memory probe */
export function useWindowListeners(platform: Platform): void {
  /*
   * Drag-and-drop is denied across the window (#116): with Tauri's `dragDropEnabled: false` a drop falls to the
   * webview, which navigates to the file. Capture, so nothing below stops it first; no conditions, as each hands its
   * other side back to the webview; `dragenter`/`dragover` too, as they answer "can it drop here". Only a floor: the
   * composer and the session panels still call preventDefault themselves.
   */
  useEffect(() => {
    // Text dragged over a text field is editing. A drag with a file from the OS is still blocked (`isOsFileDrag`, #286):
    // in WebKit, selected conversation text with a screenshot carries `Files` but is not one
    const editable = (target: EventTarget | null): boolean => {
      const el = target instanceof Element ? target : null
      return !!el?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
    }
    const deny = (e: globalThis.DragEvent) => {
      if (editable(e.target) && !isOsFileDrag([...(e.dataTransfer?.types ?? [])])) return
      e.preventDefault()
    }
    const opts = { capture: true } as const
    for (const type of ['dragenter', 'dragover', 'drop'] as const) {
      window.addEventListener(type, deny, opts)
    }
    return () => {
      for (const type of ['dragenter', 'dragover', 'drop'] as const) {
        window.removeEventListener(type, deny, opts)
      }
    }
  }, [])

  // So no drop target takes a drag that starts here for a file from the OS (INTERNAL_DRAG_MIME, #286)
  useEffect(() => markInternalDrags(window), [])

  // A scrollbar shows for a moment after the person scrolls (scrollShown.ts)
  useEffect(() => markScrolling(window), [])

  // Asks the host now and then whether its memory probe is on; counts only while it is (#2792)
  useEffect(() => startMemoryProbe(platform.diagnostics), [platform])
}
