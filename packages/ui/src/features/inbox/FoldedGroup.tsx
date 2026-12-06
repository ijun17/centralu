import type { ReactNode } from 'react'
import { Fold } from '../../components/Fold.jsx'
import { ChevronIcon } from '../../components/icons.jsx'

/** A part of the Inbox's list folded under its name and count (and how many are unread, when any), opened in place by a press (All mail) */
export function FoldedGroup({
  label,
  count,
  unread = 0,
  open,
  onToggle,
  testId,
  children,
}: {
  label: string
  count: number
  unread?: number
  open: boolean
  onToggle: () => void
  testId: string
  children: ReactNode
}) {
  return (
    <>
      <button
        type="button"
        className="flex items-center gap-1.5 px-4 py-2 text-left text-xs text-ink-faint transition-colors hover:text-ink-muted"
        aria-expanded={open}
        onClick={onToggle}
        data-testid={`${testId}-toggle`}
      >
        <ChevronIcon open={open} />
        {label}
        <span className="readout">{count}</span>
        {unread > 0 && (
          <>
            {' · '}
            <span className="readout">{unread}</span> unread
          </>
        )}
      </button>
      <Fold open={open} testId={testId}>
        <ul className="flex flex-col gap-0.5 p-1">{children}</ul>
      </Fold>
    </>
  )
}
