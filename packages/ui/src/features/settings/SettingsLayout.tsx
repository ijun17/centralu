import { useState, type ComponentType, type HTMLAttributes, type ReactNode } from 'react'
import { ListRow } from '../../components/ListRow.jsx'
import { Surface } from '../../components/Surface.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

// The parts every Settings category is laid out with, so the pages read as one window. `More` stays in the page while
// closed (`hidden`): what a row says for safety stays there for a screen reader's search and a test reading the text.
/** The rail: a row per category, the chosen one `current` */
export function SettingsNav<Id extends string>({
  categories,
  current,
  onPick,
}: {
  categories: readonly { id: Id; label: string; Icon: ComponentType<{ size?: number }> }[]
  current: Id
  onPick: (id: Id) => void
}) {
  return (
    <nav className="w-[196px] shrink-0 overflow-y-auto border-r border-line p-2" data-testid="settings-nav" aria-label="Settings categories">
      <ul className="space-y-px">
        {categories.map((c) => (
          <ListRow key={c.id} current={c.id === current} onClick={() => onPick(c.id)} testId={`settings-tab-${c.id}`}>
            <span
              className={`flex items-center gap-2.5 whitespace-nowrap text-md ${c.id === current ? '' : 'text-ink-muted group-hover/listrow:text-ink'}`}
            >
              <span className={c.id === current ? '' : 'text-ink-faint group-hover/listrow:text-ink-muted'}>
                <c.Icon size={14} />
              </span>
              {c.label}
            </span>
          </ListRow>
        ))}
      </ul>
    </nav>
  )
}

export function SettingsPage({
  title,
  lead,
  children,
  testId,
}: {
  title: string
  lead?: ReactNode
  children: ReactNode
  testId?: string
}) {
  return (
    <section data-testid={testId}>
      <header className="mb-5">
        <h3 className="text-display font-medium leading-tight text-ink">{title}</h3>
        {lead && <p className="mt-1 text-sm leading-body text-ink-faint">{lead}</p>}
      </header>
      <div className="space-y-6">{children}</div>
    </section>
  )
}

export function SettingsGroup({
  title,
  hint,
  action,
  children,
  testId,
  className = '',
}: {
  title?: ReactNode
  hint?: ReactNode
  /** A control beside the heading (Reset to defaults, Delete all archived sessions…) */
  action?: ReactNode
  children: ReactNode
  testId?: string
  className?: string
}) {
  return (
    <div className={className} data-testid={testId}>
      {(title || action) && (
        <div className="mb-2 flex items-end gap-3 px-1">
          <div className="min-w-0 flex-1">
            {title && <h4 className="text-xs font-medium text-ink-muted">{title}</h4>}
            {hint && <div className="mt-0.5 text-xs leading-body text-ink-faint">{hint}</div>}
          </div>
          {action}
        </div>
      )}
      <SettingsCard>{children}</SettingsCard>
    </div>
  )
}

/** The card alone: rows split by hairlines, for a list that brings its own heading. `as="li"` for a card in a list */
export function SettingsCard({
  as: Tag = 'div',
  children,
  className = '',
  testId,
  ...rest
}: {
  as?: 'div' | 'li' | 'ul'
  children: ReactNode
  className?: string
  testId?: string
} & Omit<HTMLAttributes<HTMLElement>, 'className' | 'children'>) {
  return (
    <Surface as={Tag} className={`divide-y divide-line ${className}`.trim()} data-testid={testId} {...rest}>
      {children}
    </Surface>
  )
}

/** A quiet line inside a card, where its list is empty */
export function SettingsEmpty({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <EmptyState size="sm" className="px-4 py-3" testId={testId}>
      {children}
    </EmptyState>
  )
}

export function SettingsRow({
  label,
  hint,
  more,
  control,
  children,
  testId,
  className = '',
}: {
  label: ReactNode
  hint?: ReactNode
  /** The rest of the explanation, behind `More`; opened, it runs the row's full width under the control */
  more?: ReactNode
  control?: ReactNode
  /** What follows the row under it (a confirmation, a list the switch turns on) */
  children?: ReactNode
  testId?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`px-4 py-3 ${className}`.trim()} data-testid={testId}>
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink">{label}</div>
          {(hint || more) && (
            <div className="mt-0.5 text-xs leading-body text-ink-faint">
              {hint}
              {more && <MoreButton open={open} onToggle={() => setOpen((v) => !v)} />}
            </div>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {more && <MoreText open={open}>{more}</MoreText>}
      {children}
    </div>
  )
}

/** "More": the rest of a hint, opened in place; kept in the page while closed (see the file's top) */
export function More({ children, label = 'More' }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <MoreButton open={open} label={label} onToggle={() => setOpen((v) => !v)} />
      <MoreText open={open}>{children}</MoreText>
    </>
  )
}

function MoreButton({ open, label = 'More', onToggle }: { open: boolean; label?: string; onToggle: () => void }) {
  return (
    <>
      {' '}
      <button
        type="button"
        aria-expanded={open}
        className="text-ink-muted underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
        onClick={onToggle}
      >
        {open ? 'Less' : label}
      </button>
    </>
  )
}

function MoreText({ open, children }: { open: boolean; children: ReactNode }) {
  return <span className={`mt-1.5 text-xs leading-body text-ink-faint ${open ? 'block' : 'hidden'}`}>{children}</span>
}
