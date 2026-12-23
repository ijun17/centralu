import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { rowFill } from './ListRow.jsx'

const ROW = 'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm'
export const ROW_HINT = 'readout block truncate text-2xs text-ink-faint'

export function OptionRow({
  selected,
  active = false,
  hint,
  role,
  onClick,
  children,
  'data-testid': testId,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'aria-pressed' | 'aria-selected' | 'tabIndex'> & {
  selected?: boolean
  active?: boolean
  hint?: ReactNode
  role?: 'option'
  'data-testid': string
}) {
  const body = hint ? (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-center gap-2">{children}</span>
      <span className={ROW_HINT}>{hint}</span>
    </span>
  ) : (
    children
  )
  if (!onClick) {
    return (
      <div className={`${ROW} text-ink-faint`} data-testid={testId}>
        {body}
      </div>
    )
  }
  return (
    <button
      type="button"
      role={role}
      aria-pressed={role ? undefined : selected}
      aria-selected={role && active}
      tabIndex={role && -1}
      data-cursor={active || undefined}
      onClick={onClick}
      className={`${ROW} disabled:pointer-events-none disabled:opacity-50 ${rowFill({ selected: selected || active })} ${selected || active ? 'text-ink' : 'text-ink-muted hover:text-ink'}`}
      data-testid={testId}
      {...rest}
    >
      {body}
    </button>
  )
}
