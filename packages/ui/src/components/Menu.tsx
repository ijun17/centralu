import { useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Anchor } from './anchored.js'
import { isMenuKey } from './contextMenu.js'
import { PlacedPopover, type PopoverSide } from './Popover.js'
import { usePresence } from './presence.js'

const ITEMS = '[role^="menuitem"]:not(:disabled)'

type MenuProps = {
  open: boolean
  onClose: () => void
  anchor: Anchor
  trigger?: HTMLElement | null
  testId: string
  className?: string
  side?: PopoverSide
  align?: 'left' | 'right'
  style?: CSSProperties
  children: ReactNode
}

export function Menu(props: MenuProps) {
  const { shown, leaving } = usePresence(props.open)
  return shown ? <ShownMenu {...props} leaving={leaving} /> : null
}

function ShownMenu({
  open,
  leaving,
  onClose,
  anchor,
  trigger = null,
  testId,
  className = 'w-48',
  side,
  align,
  style,
  children,
}: MenuProps & { leaving: boolean }) {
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
    if (isMenuKey(e) || (e.repeat && e.key === 'Enter')) return e.preventDefault()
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
    <PlacedPopover open={open} leaving={leaving} onClose={onClose} anchor={anchor} trigger={trigger} side={side} align={align} className={className} style={style} role="menu" testId={testId} onKeyDown={keys} onContextMenu={(e) => e.preventDefault()} surfaceRef={ref} focusOn={anchor && 'byKey' in anchor ? ITEMS : undefined}>
      {children}
    </PlacedPopover>
  )
}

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
  disabled?: boolean
  pending?: boolean
  title?: string
  trailing?: ReactNode
  describedBy?: string
}) {
  return (
    <menu-item className="block" name={label}>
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
    </menu-item>
  )
}

export const thenClose = (onClose: () => void) => (fn: () => void) => () => {
  fn()
  onClose()
}

export function MenuDivider() {
  return <div className="my-1 border-t border-line" />
}
