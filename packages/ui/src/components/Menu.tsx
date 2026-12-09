import { useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Anchor } from './anchored.js'
import { Popover, type PopoverSide } from './Popover.js'

/** The items the keyboard moves between: a pending one keeps focus, a disabled one is skipped */
const ITEMS = '[role^="menuitem"]:not(:disabled)'

/**
 * A menu of actions: a `Popover` with the menu role. ↑ and ↓ move between its items, round at the ends; Tab from its button
 * goes to the first item and Shift+Tab from there back (#1531), as it is drawn last in the document. Focus stays on the
 * button when it opens.
 */
export function Menu({
  open,
  onClose,
  anchor,
  trigger = null,
  testId,
  className = 'w-48',
  side,
  align,
  style,
  children,
}: {
  open: boolean
  onClose: () => void
  anchor: Anchor
  /** The button that opens it: Escape and Shift+Tab give it the keyboard back, Tab from it goes in */
  trigger?: HTMLElement | null
  testId: string
  /** Its width: a row menu's by default, wider for one that reads out a state */
  className?: string
  side?: PopoverSide
  align?: 'left' | 'right'
  style?: CSSProperties
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])]

  useEffect(() => {
    if (!open || !trigger) return
    const into = (e: KeyboardEvent) => {
      const first = items()[0]
      if (e.key !== 'Tab' || e.shiftKey || !first) return
      e.preventDefault()
      first.focus()
    }
    trigger.addEventListener('keydown', into)
    return () => trigger.removeEventListener('keydown', into)
  }, [open, trigger])

  const keys = (e: ReactKeyboardEvent) => {
    const list = items()
    const at = list.findIndex((el) => el === document.activeElement)
    if (e.key === 'Tab' && e.shiftKey && at === 0 && trigger) {
      e.preventDefault()
      trigger.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      list[at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length]?.focus()
    }
  }

  return (
    <Popover open={open} onClose={onClose} anchor={anchor} trigger={trigger} side={side} align={align} className={className} style={style} role="menu" testId={testId} onKeyDown={keys} surfaceRef={ref}>
      {children}
    </Popover>
  )
}

/** One item of a menu. Closing is bundled into onClick (`thenClose`): the caller that opens the menu is the one that knows onClose */
export function MenuItem({
  label,
  onClick,
  testId,
  danger,
  disabled,
  pending,
  title,
  trailing,
  describedBy,
}: {
  label: string
  onClick: () => void
  testId: string
  danger?: boolean
  /** Shown but not pressable, with `title` saying why (a linked machine that is not connected, #734) */
  disabled?: boolean
  /** Under way (#1533): reads as disabled and presses nothing, but keeps focus, which a disabled button would drop */
  pending?: boolean
  title?: string
  /** A mark at the item's right end (a machine's link state, #734) */
  trailing?: ReactNode
  /** The id of text that says more about the item, read with it (#1533: why the last attempt failed) */
  describedBy?: string
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={pending ? undefined : onClick}
      disabled={disabled}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      title={title}
      aria-describedby={describedBy}
      className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-hover/60 disabled:opacity-50 disabled:hover:bg-transparent aria-disabled:opacity-50 aria-disabled:hover:bg-transparent ${
        danger ? 'text-ink-muted hover:text-ink-signal' : 'text-ink-muted hover:text-ink'
      } ${trailing ? 'flex items-center justify-between gap-2' : ''}`}
    >
      {trailing ? <span className="truncate">{label}</span> : label}
      {trailing}
    </button>
  )
}

/** An item's press, then the menu closed: `pick(onRename)` for each item of a menu given `pick = thenClose(onClose)` */
export const thenClose = (onClose: () => void) => (fn: () => void) => () => {
  fn()
  onClose()
}

/** The line that sets a menu's parts apart: its dangerous action (Delete, Archive) from the everyday ones */
export function MenuDivider() {
  return <div className="my-1 border-t border-line" />
}
