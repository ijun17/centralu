import type { ReactNode } from 'react'
import { Menu } from '../../../components/Menu.jsx'
import { SIDEBAR_VARS } from '../layout.js'

export function menuTrigger(anchorEl: HTMLElement | null): HTMLElement | null {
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
  anchorEl: HTMLElement | null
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
