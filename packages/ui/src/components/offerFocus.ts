import { isTextEntry } from '../app/keys.js'

export function mayTakeFocus(holder: EventTarget | null, el: EventTarget | null): boolean {
  return !holder || holder === el || !isTextEntry(holder)
}

export function offerFocus(el: HTMLElement | null, opts?: FocusOptions): boolean {
  if (!el || typeof document === 'undefined') return false
  if (!mayTakeFocus(document.activeElement, el)) return false
  el.focus(opts)
  return document.activeElement === el
}
