import type { ButtonHTMLAttributes } from 'react'
import { ChevronIcon } from './icons.jsx'

export function Disclosure({
  open,
  onToggle,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'onClick' | 'aria-expanded'> & {
  open: boolean
  onToggle: () => void
  'data-testid': string
}) {
  return (
    <button
      type="button"
      className="flex min-w-0 max-w-full items-center gap-2 py-1 text-left text-xs text-ink-faint transition-colors hover:text-ink"
      aria-expanded={open}
      onClick={onToggle}
      {...rest}
    >
      <ChevronIcon open={open} />
      {children}
    </button>
  )
}
