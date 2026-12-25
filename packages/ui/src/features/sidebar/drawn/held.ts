import { create } from 'zustand'
import type { SessionDraft } from '../rows/SessionNameInput.jsx'

export type HeldMenu = { of: 'session' | 'project'; id: string; anchor: HTMLElement | { x: number; y: number } }

export const useHeldUi = create<{
  menu: HeldMenu | null
  renaming: string | null
  draft: SessionDraft | null
  focused: string | null
  confirming: string | null
  handingOff: string | null
  deleting: string | null
}>(() => ({ menu: null, renaming: null, draft: null, focused: null, confirming: null, handingOff: null, deleting: null }))

export const hold = useHeldUi.setState

export const startRenaming = (id: string | null): void => hold({ renaming: id, draft: null })
export const menuIsOf = (menu: HeldMenu | null, of: HeldMenu['of'], id: string): boolean => menu?.of === of && menu.id === id

export function toggleMenu(of: HeldMenu['of'], id: string, anchor: HTMLElement): void {
  hold(({ menu }) => ({ menu: menuIsOf(menu, of, id) ? null : { of, id, anchor } }))
}
