import { createContext, useContext, useEffect, useId, useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { SessionDraft } from '../rows/SessionNameInput.jsx'

export type HeldMenu = { of: 'session' | 'project'; id: string; row: string | null; anchor: HTMLElement | { x: number; y: number } }

type HeldUi = {
  menu: HeldMenu | null
  renaming: { id: string; row: string | null } | null
  draft: SessionDraft | null
  focused: string | null
  confirming: string | null
  handingOff: string | null
  deleting: string | null
}
const NOTHING_HELD: HeldUi = { menu: null, renaming: null, draft: null, focused: null, confirming: null, handingOff: null, deleting: null }

export const useHeldUi = create<HeldUi>(() => NOTHING_HELD)

export const hold = useHeldUi.setState

export const startRenaming = (id: string, row: string | null): void => hold({ renaming: { id, row }, draft: null })
export const endRenaming = (): void => hold({ renaming: null, draft: null })
export const useLetGoAtTheEnd = (): void => useEffect(() => () => hold(NOTHING_HELD), [])

export const RowContext = createContext<string | null>(null)
export const useRow = (): string | null => useContext(RowContext)

export function useRenamingHere(sessionId: string | null): { row: string; renaming: boolean } {
  const row = useId()
  const at = useHeldUi((h) => (sessionId !== null && h.renaming?.id === sessionId ? (h.renaming.row ?? 'free') : null))
  useLayoutEffect(() => {
    if (sessionId && at === 'free') hold({ renaming: { id: sessionId, row } })
  }, [sessionId, at, row])
  useLayoutEffect(
    () => () =>
      hold(({ menu, renaming }) => ({
        menu: menu?.row === row ? { ...menu, row: null } : menu,
        renaming: renaming?.row === row ? { ...renaming, row: null } : renaming,
      })),
    [row],
  )
  return { row, renaming: at === row }
}

export const menuIsOf = (menu: HeldMenu | null, of: HeldMenu['of'], id: string): boolean => menu?.of === of && menu.id === id

export function toggleMenu(of: HeldMenu['of'], id: string, row: string | null, anchor: HTMLElement): void {
  hold(({ menu }) => ({ menu: menuIsOf(menu, of, id) ? null : { of, id, row, anchor } }))
}
