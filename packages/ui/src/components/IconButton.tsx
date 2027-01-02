import type { MouseEventHandler, ReactNode, Ref } from 'react'
import { Tooltip, type TipAnchor } from './primitives.jsx'

export function IconButton({
  label,
  onClick,
  children,
  testId,
  disabled,
  busy = false,
  type = 'button',
  placement = 'bottom',
  align = 'left',
  lit = false,
  haspopup,
  expanded,
  ref,
  className = '',
  anchor,
}: {
  label: string
  onClick?: MouseEventHandler<HTMLButtonElement>
  children: ReactNode
  testId?: string
  disabled?: boolean
  busy?: boolean
  type?: 'button' | 'submit'
  placement?: 'bottom' | 'top'
  align?: 'left' | 'right'
  lit?: boolean
  haspopup?: 'menu' | 'dialog'
  expanded?: boolean
  ref?: Ref<HTMLButtonElement>
  className?: string
  anchor?: TipAnchor
}) {
  return (
    <Tooltip content={label} placement={placement} align={align} {...anchor}>
      <button
        ref={ref}
        type={type}
        className={`flex items-center justify-center rounded-md p-1 transition-colors hover:bg-surface-hover/60 hover:text-ink disabled:opacity-50 ${
          lit ? 'text-ink' : 'text-ink-faint'
        } ${className}`}
        onClick={busy ? undefined : onClick}
        disabled={disabled}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        aria-label={label}
        aria-haspopup={haspopup}
        aria-expanded={expanded}
        data-testid={testId}
      >
        {children}
      </button>
    </Tooltip>
  )
}
