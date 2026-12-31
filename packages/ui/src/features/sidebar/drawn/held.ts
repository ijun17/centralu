import { createContext, useContext, useEffect, useId, useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { RowMenuAnchor } from '../../../components/RowMenu.jsx'
import type { SessionDraft } from '../rows/SessionNameInput.jsx'

export type HeldMenu = { of: 'session' | 'project'; id: string; row: string | null; anchor: NonNullable<RowMenuAnchor> }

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
export function useLetGoWithoutARow(): void {
  const lost = useHeldUi((h) => h.renaming !== null && h.renaming.row === null)
  useEffect(() => {
    if (!lost) return
    const frame = requestAnimationFrame(endRenaming)
    return () => cancelAnimationFrame(frame)
  }, [lost])
}
export const useLetGoAtTheEnd = (): void => useEffect(() => () => hold(NOTHING_HELD), [])

type Row = { id: string | null; pressFolds: boolean; renamesInName: boolean }
export const RowContext = createContext<Row>({ id: null, pressFolds: false, renamesInName: false })
export const useRow = (): Row => useContext(RowContext)

export function useRenamingHere(sessionId: string | null): { row: string; renaming: boolean } {
  const row = useId()
  const at = useHeldUi((h) => (sessionId !== null && h.renaming?.id === sessionId ? (h.renaming.row ?? 'free') : null))
  useLayoutEffect(() => {
    if (sessionId && at === 'free') hold({ renaming: { id: sessionId, row } })
  }, [sessionId, at, row])
  useLayoutEffect(
    () => () => {
      const { menu, renaming } = useHeldUi.getState()
      if (menu?.row === row) hold({ menu: { ...menu, row: null } })
      if (renaming?.row === row) hold({ renaming: { ...renaming, row: null } })
    },
    [row],
  )
  return { row, renaming: at === row }
}

export const menuIsOf = (menu: HeldMenu | null, of: HeldMenu['of'], id: string): boolean => menu?.of === of && menu.id === id

export function toggleMenu(of: HeldMenu['of'], id: string, row: string | null, anchor: HTMLElement): void {
  hold(({ menu }) => ({ menu: menuIsOf(menu, of, id) ? null : { of, id, row, anchor } }))
}
