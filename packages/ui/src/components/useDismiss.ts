import { useEffect, useRef, type RefObject } from 'react'
import { isPlainEscape } from '../app/keys.js'
import { coveringLayerOpened } from '../store/layers.js'
import { useStore } from '../store/store.js'
import { giveFocusBack } from './focusReturn.js'
import { holdsInner, type Layer } from './outerLayer.js'

export function useDismiss({
  open = true,
  onClose,
  refs,
  returnFocusTo,
  closeOnBlur = refs !== undefined,
  closeOverWindow = true,
  layer,
}: {
  open?: boolean
  onClose: () => void
  refs?: readonly RefObject<Element | null>[]
  returnFocusTo?: RefObject<HTMLElement | null> | HTMLElement | null
  closeOnBlur?: boolean | 'into-frame'
  closeOverWindow?: boolean
  layer?: Layer
}): void {
  const latest = useRef({ onClose, refs, returnFocusTo, layer })
  latest.current = { onClose, refs, returnFocusTo, layer }
  const watchesOutside = refs !== undefined
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const { refs: inside, onClose: close, layer: own } = latest.current
      const target = e.target as Node
      if (own && holdsInner(own, target)) return
      if (inside && !inside.some((r) => r.current?.contains(target))) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainEscape(e) || latest.current.layer?.inner.size) return
      const { onClose: close, refs: inside, returnFocusTo: back } = latest.current
      e.stopPropagation()
      const holder = document.activeElement
      const mine = !holder || holder === document.body || !!inside?.some((r) => r.current?.contains(holder))
      close()
      const to = back && 'current' in back ? back.current : back
      if (mine) giveFocusBack(to)
    }
    const onBlur = () => {
      if (closeOnBlur === true || document.activeElement instanceof HTMLIFrameElement) latest.current.onClose()
    }
    const stopWatchingWindows = closeOverWindow
      ? useStore.subscribe((now, before) => {
          if (coveringLayerOpened(before, now)) latest.current.onClose()
        })
      : undefined
    if (watchesOutside) window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    if (closeOnBlur) window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      stopWatchingWindows?.()
    }
  }, [open, watchesOutside, closeOnBlur, closeOverWindow])
}
