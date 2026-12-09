import type { ReactNode } from 'react'
import { Menu } from '../../../components/Menu.jsx'
import { SIDEBAR_VARS } from '../layout.js'

/** The button that opened a row menu, from the box that holds it: what the keyboard returns to */
export function menuTrigger(anchorEl: HTMLElement | null): HTMLElement | null {
  return anchorEl?.querySelector('button') ?? anchorEl
}

/** A row's menu: under the box that holds its button, right edges lined up, in the sidebar's own line colour (SIDEBAR_VARS), which a menu drawn into the body does not inherit */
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
  /** The menu's width, wider than a row menu's for one that reads out a state (the machine badge's) */
  className?: string
}) {
  return (
    <Menu open={open} anchor={anchorEl} trigger={menuTrigger(anchorEl)} testId={testId} onClose={onClose} className={className} align="right" style={SIDEBAR_VARS}>
      {children}
    </Menu>
  )
}
