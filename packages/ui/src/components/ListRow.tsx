import type { ReactNode } from 'react'

/**
 * A row of a list the person moves through (docs/design-system.md §11): the whole row is one button, the row the keys
 * are on is filled (`active`) and the others take a lighter fill under the pointer. It is a size container, so what it
 * holds can wrap at a narrow width (`@max-[32rem]:`, §6). `trailing` stands beside the button (a row's own actions,
 * which a button may not hold), `below` under it (an approval's question). `leaving`: on its way out, it fades and takes no press
 * (design-system §9). `current`: the page the person is on (a Settings category), selected rather than the keys' row.
 * What it holds follows the pointer with `group-hover/listrow:`.
 */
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
