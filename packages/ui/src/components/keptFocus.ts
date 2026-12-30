import { useLayoutEffect, type RefObject } from 'react'

export function useKeptFocus(place: RefObject<HTMLElement | null>): void {
  const active = typeof document === 'undefined' ? null : document.activeElement
  const holder = active?.matches('button:focus-visible') && place.current?.contains(active) ? active : null
  useLayoutEffect(() => {
    if (holder && (!holder.isConnected || holder.closest('[inert]'))) place.current?.focus({ preventScroll: true })
  })
}
