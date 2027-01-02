import type { ReactNode } from 'react'
import { Disclosure } from '../../components/Disclosure.jsx'
import { Fold } from '../../components/Fold.jsx'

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
    <inbox-group name={label} count={count} className="block">
      <div className="px-4 py-1">
        <Disclosure open={open} onToggle={onToggle} data-testid={`${testId}-toggle`}>
          <span className="readout">
            {label} {count}
            {unread > 0 && ` · ${unread} unread`}
          </span>
        </Disclosure>
      </div>
      <Fold open={open} testId={testId}>
        <ul className="flex flex-col gap-0.5 p-1">{children}</ul>
      </Fold>
    </inbox-group>
  )
}
