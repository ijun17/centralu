import { useLayoutEffect, type RefObject } from 'react'

export function useKeptFocus(place: RefObject<HTMLElement | null>, keeper = place): void {
  const active = typeof document === 'undefined' ? null : document.activeElement
  const goesOn = active?.matches('button:focus-visible') || active === keeper.current
  const holder = goesOn && place.current?.contains(active) ? active : null
  useLayoutEffect(() => {
    const now = document.activeElement
    if (holder && (now === document.body || now?.closest('[inert]'))) focusOnce(keeper.current)
  })
}

function focusOnce(el: HTMLElement | null): void {
  if (el && !el.hasAttribute('tabindex')) {
    el.tabIndex = -1
    el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true })
  }
  el?.focus({ preventScroll: true })
}
