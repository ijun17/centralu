import type { ReactNode } from 'react'

export function ListRow({
  active = false,
  current = false,
  leaving = false,
  onClick,
  testId,
  trailing,
  below,
  children,
}: {
  active?: boolean
  current?: boolean
  leaving?: boolean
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
      className={`group/listrow @container rounded-field transition-colors ${current ? 'bg-surface-selected text-ink' : active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'} ${leaving ? 'cc-fade-out pointer-events-none' : ''}`}
    >
      <div className="flex items-center">
        <button
          className="min-w-0 flex-1 py-2 pl-3 pr-3 text-left"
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
