import { useLayoutEffect, useState } from 'react'

export const LEAVE_MS = 150

export function usePresence(open: boolean, ms = LEAVE_MS): { shown: boolean; leaving: boolean } {
  const [prev, setPrev] = useState(open)
  const [leaving, setLeaving] = useState(false)
  if (prev !== open) {
    setPrev(open)
    setLeaving(!open && ms > 0)
  }
  useLayoutEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving(false), ms)
    return () => clearTimeout(t)
  }, [leaving, ms])
  return { shown: open || leaving, leaving: !open && leaving }
}

export function useHeld<T>(value: T | null | undefined): T | null {
  const [held, setHeld] = useState<T | null>(value ?? null)
  if (value != null && value !== held) setHeld(value)
  return value ?? held
}
