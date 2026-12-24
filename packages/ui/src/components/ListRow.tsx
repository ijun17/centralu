import type { ReactNode } from 'react'

export const rowFill = ({ selected = false, active = false }: { selected?: boolean; active?: boolean }) =>
  `transition-colors ${selected ? 'bg-surface-selected' : active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'}`

export function ListRow({
  active = false,
  current = false,
  leaving = false,
  compact = false,
  onClick,
  testId,
  trailing,
  below,
  children,
}: {
  active?: boolean
  current?: boolean
  leaving?: boolean
  compact?: boolean
  onClick: () => void
  testId: string
  trailing?: ReactNode
  below?: ReactNode
  children: ReactNode
}) {
  return (
    <li
      data-cursor={active || undefined}
      inert={leaving || undefined}
      className={`group/listrow @container rounded-field ${rowFill({ selected: current, active })} ${current ? 'text-ink' : ''} ${leaving ? 'cc-fade-out pointer-events-none' : ''}`}
    >
      <div className="flex items-center">
        <button
          className={`min-w-0 flex-1 px-3 text-left ${compact ? 'py-1' : 'py-2'}`}
          onClick={onClick}
          aria-current={current ? 'page' : undefined}
          data-testid={testId}
        >
          {children}
        </button>
        {trailing}
      </div>
      {below}
    </li>
  )
}
