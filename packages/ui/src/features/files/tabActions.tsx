import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const SlotCtx = createContext<HTMLElement | null>(null)

export const TabActionSlot = SlotCtx.Provider

export function TabActions({ children }: { children: ReactNode }) {
  const slot = useContext(SlotCtx)
  return slot ? createPortal(children, slot) : null
}
