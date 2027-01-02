import { useState, type ComponentType, type ReactNode } from 'react'
import { ListRow } from '../../components/ListRow.jsx'
import { Surface } from '../../components/Surface.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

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
          <ListRow key={c.id} as="settings-tab" facts={{ name: c.label, selected: c.id === current }} current={c.id === current} onClick={() => onPick(c.id)} testId={`settings-tab-${c.id}`}>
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
  action?: ReactNode
  children: ReactNode
  testId?: string
  className?: string
}) {
  return (
    <settings-group className={`block ${className}`.trim()} data-testid={testId}>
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
    </settings-group>
  )
}

export function SettingsCard({
  as: Tag = 'div',
  children,
  className = '',
  testId,
}: {
  as?: 'div' | 'ul'
  children: ReactNode
  className?: string
  testId?: string
}) {
  return (
    <Surface as={Tag} className={`divide-y divide-line ${className}`.trim()} data-testid={testId}>
      {children}
    </Surface>
  )
}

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
  more?: ReactNode
  control?: ReactNode
  children?: ReactNode
  testId?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <settings-row className={`block px-4 py-3 ${className}`.trim()} data-testid={testId}>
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
    </settings-row>
  )
}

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
