import { useEffect, useRef, useState, type RefObject } from 'react'
import { isTextEntry } from '../app/keys.js'

export function useFocusReturn(open: boolean, layer?: RefObject<HTMLElement | null>, opener: Element | null = null): void {
  const lastOpener = useRef(opener)
  lastOpener.current = opener
  const [wasOpen, setWasOpen] = useState(false)
  const [before, setBefore] = useState<readonly Element[]>([])
  if (open !== wasOpen) {
    setWasOpen(open)
    setBefore(open ? focusedSoFar() : [])
  }
  useEffect(() => {
    if (!open) return
    const node = layer?.current ?? null
    return () => {
      returnFocus(lastOpener.current ? [...before, lastOpener.current] : before, node)
    }
  }, [open, before, layer])
}

let givingBack = false
let heldAsWindowLeft: EventTarget | null = null
let cameWithWindow = false
export const focusIsGivenBack = (): boolean => givingBack || cameWithWindow

export function giveFocusBack(el: HTMLElement | null | undefined, opts?: FocusOptions): void {
  givingBack = true
  el?.focus(opts)
  givingBack = false
  if (el && !document.hasFocus()) heldAsWindowLeft = el
}

const RECENT = 16
let recent: Element[] = []
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener(
    'focusout',
    (e) => {
      heldAsWindowLeft = e.target === document.activeElement ? e.target : null
    },
    true,
  )
  document.addEventListener(
    'focusin',
    (e) => {
      cameWithWindow = e.target === heldAsWindowLeft
      const now = document.activeElement
      recent = (e.relatedTarget || cameWithWindow ? recent : withoutLeftButtons()).filter((el) => el.isConnected && el !== now)
      if (now) recent.push(now)
      if (recent.length > RECENT) recent.shift()
    },
    true,
  )
}

function focusedSoFar(): Element[] {
  if (typeof document === 'undefined') return []
  const now = document.activeElement
  if (!now || now === document.body) return withoutLeftButtons()
  return now !== recent.at(-1) ? [...recent, now] : [...recent]
}

function withoutLeftButtons(): Element[] {
  const lastWentWithItsLayer = recent.at(-1)?.isConnected === false
  const kept = lastWentWithItsLayer ? [...recent] : recent.filter(isTextEntry)
  const focusOpensKeyboard = matchMedia('(pointer: coarse)').matches
  return focusOpensKeyboard ? kept.filter((el) => !isTextEntry(el)) : kept
}

function returnFocus(before: readonly Element[], layer: Element | null = null): boolean {
  if (typeof document === 'undefined') return false
  const now = document.activeElement
  if (now instanceof HTMLElement && layer?.contains(now)) now.blur()
  else if (now && now !== document.body && now.isConnected) return false
  for (let i = before.length - 1; i >= 0; i--) {
    const el = before[i]
    if (!(el instanceof HTMLElement) || el === document.body || !el.isConnected || el.closest('[inert]')) continue
    if (layer?.contains(el)) continue
    giveFocusBack(el, { preventScroll: true })
    if (document.activeElement === el) return true
  }
  return false
}
