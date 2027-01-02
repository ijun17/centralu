import { useCallback, useEffect, useId, type KeyboardEvent, type RefObject } from 'react'
import { composingKey } from '../app/keys.js'

export function useDialogFocus(
  panelRef: RefObject<HTMLElement | null>,
  open = true,
): { role: 'dialog'; 'aria-modal': 'true'; tabIndex: -1; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void } {
  const headingId = useId()
  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    if (!panel.hasAttribute('aria-label') && !panel.hasAttribute('aria-labelledby')) {
      const heading = panel.querySelector('h1, h2, h3')
      if (heading) {
        heading.id ||= headingId
        panel.setAttribute('aria-labelledby', heading.id)
      }
    }
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true })
    open_.push(panel)
    const onPageKey = (e: globalThis.KeyboardEvent) => {
      if (open_.at(-1) !== panel || !tabKey(e)) return
      const holder = document.activeElement
      if (holder && holder !== document.body) return
      const next = trapTarget(focusablesIn(panel), panel, panel, e.shiftKey)
      if (!next) return
      e.preventDefault()
      next.focus()
    }
    document.addEventListener('keydown', onPageKey)
    return () => {
      document.removeEventListener('keydown', onPageKey)
      open_.splice(open_.lastIndexOf(panel), 1)
    }
  }, [open, panelRef, headingId])

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (!tabKey(e.nativeEvent)) return
      const panel = panelRef.current
      if (!panel) return
      const next = trapTarget(focusablesIn(panel), document.activeElement, panel, e.shiftKey)
      if (!next) return
      e.preventDefault()
      next.focus()
    },
    [panelRef],
  )

  return { role: 'dialog', 'aria-modal': 'true', tabIndex: -1, onKeyDown }
}

const open_: HTMLElement[] = []

export function tabKey(e: Pick<globalThis.KeyboardEvent, 'key' | 'defaultPrevented' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing' | 'keyCode'>): boolean {
  return e.key === 'Tab' && !e.defaultPrevented && !e.altKey && !e.metaKey && !e.ctrlKey && !composingKey(e)
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function focusablesIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      el.tabIndex >= 0 && !el.closest('[inert]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden',
  )
}

export function trapTarget<T>(focusables: readonly T[], active: unknown, panel: unknown, shift: boolean): T | null {
  const n = focusables.length
  if (n === 0) return null
  if (active === panel) return shift ? focusables[n - 1]! : focusables[0]!
  const at = focusables.indexOf(active as T)
  if (at < 0) return null
  return focusables[(at + (shift ? n - 1 : 1)) % n]!
}
