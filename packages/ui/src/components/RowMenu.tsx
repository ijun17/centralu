import type { ReactNode } from 'react'
import { Menu } from './Menu.jsx'
import type { MenuPoint } from './contextMenu.js'
import { SIDEBAR_VARS } from '../features/sidebar/layout.js'

type OpenAnchor = HTMLElement | MenuPoint
export type RowMenuAnchor = OpenAnchor | null
export type OpenRowMenu = { id: string; el: OpenAnchor }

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
