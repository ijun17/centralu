import type { ReactNode } from 'react'

/**
 * A row of a list the person moves through (docs/design-system.md §11): the whole row is one button, the row the keys
 * are on is filled (`active`) and the others take a lighter fill under the pointer. It is a size container, so what it
 * holds can wrap at a narrow width (`@max-[32rem]:`, §6). `trailing` stands beside the button (a row's own actions,
 * which a button may not hold), `below` under it (an approval's question). `current`: the page the person is on (a
 * Settings category), selected rather than the keys' row. What it holds follows the pointer with `group-hover/listrow:`.
 */
export function ListRow({
  active = false,
  current = false,
  onClick,
  testId,
  trailing,
  below,
  children,
}: {
  active?: boolean
  current?: boolean
  onClick: () => void
  testId: string
  trailing?: ReactNode
  below?: ReactNode
  children: ReactNode
}) {
  return (
    <li
      data-cursor={active || undefined}
      className={`group/listrow @container rounded-field transition-colors ${current ? 'bg-surface-selected text-ink' : active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'}`}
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
