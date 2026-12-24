import { useEffect } from 'react'
import type { Platform } from '@cc/platform/ports'
import { markScrolling } from '../components/scrollShown.js'
import { isOsFileDrag, markInternalDrags } from '../features/files/dragPath.js'
import { inlineSelectedImages } from './copiedImages.js'
import { startMemoryProbe } from './memoryProbe.js'

export function useWindowListeners(platform: Platform): void {
  useEffect(() => {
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

  useEffect(() => markInternalDrags(window), [])

  useEffect(() => markScrolling(window), [])

  useEffect(() => {
    document.addEventListener('copy', inlineSelectedImages)
    return () => document.removeEventListener('copy', inlineSelectedImages)
  }, [])

  useEffect(() => startMemoryProbe(platform), [platform])
}
