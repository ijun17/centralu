import type { ReactNode } from 'react'
import type { Facts, PageName } from '../page/elements.js'

export const rowFill = ({ selected = false, active = false }: { selected?: boolean; active?: boolean }) =>
  `transition-colors ${selected ? 'bg-surface-selected' : active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'}`

type Named<N extends PageName> = N extends PageName ? { as: N; facts: Facts<N> } : never

export function ListRow({
  as: Tag,
  facts,
  active = false,
  current = false,
  leaving = false,
  compact = false,
  expanded,
  onClick,
  testId,
  trailing,
  below,
  children,
}: Named<'mail-row' | 'schedule-row' | 'settings-tab'> & {
  active?: boolean
  current?: boolean
  leaving?: boolean
  compact?: boolean
  expanded?: boolean
  onClick: () => void
  testId: string
  trailing?: ReactNode
  below?: ReactNode
  children: ReactNode
}) {
  return (
    <Tag
      role="listitem"
      {...facts}
      inert={leaving || undefined}
      className={`group/listrow @container block rounded-field ${rowFill({ selected: current, active })} ${current ? 'text-ink' : ''} ${leaving ? 'cc-fade-out pointer-events-none' : ''}`}
    >
      <div className="flex items-center">
        <button
          className={`min-w-0 flex-1 px-3 text-left ${compact ? 'py-1' : 'py-2'}`}
          onClick={onClick}
          aria-current={current ? 'page' : undefined}
          aria-expanded={expanded}
          data-testid={testId}
        >
          {children}
        </button>
        {trailing}
      </div>
      {below}
    </Tag>
  )
}

export function RowLines({ title, titleTestId, strong = false, end, children }: { title: ReactNode; titleTestId?: string; strong?: boolean; end: ReactNode; children: ReactNode }) {
  return (
    <span className="block min-w-0 flex-1">
      <span className="flex items-baseline gap-2.5">
        <span className={`min-w-0 truncate text-md ${strong ? 'font-medium text-ink' : 'text-ink-muted'}`} data-testid={titleTestId}>
          {title}
        </span>
        <span className="readout ml-auto shrink-0 text-xs text-ink-faint">{end}</span>
      </span>
      <span className="flex items-baseline gap-2 text-xs text-ink-faint">{children}</span>
    </span>
  )
}
