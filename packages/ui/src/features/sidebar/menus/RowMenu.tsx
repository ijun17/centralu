import type { ReactNode } from 'react'
import { Menu } from '../../../components/Menu.jsx'
import { SIDEBAR_VARS } from '../layout.js'

export type RowMenuAnchor = HTMLElement | { x: number; y: number } | null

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
