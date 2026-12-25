import type { MouseEvent, ReactNode } from 'react'
import { Menu } from '../../../components/Menu.jsx'
import { SIDEBAR_VARS } from '../layout.js'

type OpenAnchor = HTMLElement | { x: number; y: number }
export type RowMenuAnchor = OpenAnchor | null
export type OpenRowMenu = { id: string; el: OpenAnchor }

export const menuAtPointer = (open: (at: { x: number; y: number }) => void) => (e: MouseEvent) => {
  if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) || e.target.closest('input')) return
  e.preventDefault()
  open({ x: e.clientX, y: e.clientY })
}

export function menuTrigger(anchorEl: RowMenuAnchor): HTMLElement | null {
  if (anchorEl && !(anchorEl instanceof HTMLElement)) return null
  return anchorEl?.querySelector('button') ?? anchorEl
}

export function RowMenu({
  open,
  anchorEl,
  testId,
  onClose,
  children,
  className,
}: {
  open: boolean
  anchorEl: RowMenuAnchor
  testId: string
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <Menu open={open} anchor={anchorEl} trigger={menuTrigger(anchorEl)} testId={testId} onClose={onClose} className={className} align="right" style={SIDEBAR_VARS}>
      {children}
    </Menu>
  )
}
