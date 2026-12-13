import type { ReactNode } from 'react'

export const EMPTY_FORMS = ['pane', 'line'] as const
export const EMPTY_LINE_SIZES = ['xs', 'sm'] as const

type Placed = { className?: string; testId?: string }
type Pane = Placed & { form: 'pane'; title: ReactNode; hint?: ReactNode; children?: ReactNode }
type Line = Placed & {
  form?: 'line'
  size?: (typeof EMPTY_LINE_SIZES)[number]
  as?: 'p' | 'li' | 'div'
  role?: string
  children: ReactNode
}

export function EmptyState(props: Pane | Line) {
  if (props.form === 'pane') {
    return (
      <div className={`flex flex-col items-center justify-center text-center ${props.className ?? ''}`.trim()} data-testid={props.testId}>
        <p className="text-md leading-body text-ink-muted">
          {props.title}
          {props.hint && <span className="mt-1 block text-xs text-ink-faint">{props.hint}</span>}
        </p>
        {props.children}
      </div>
    )
  }
  const { as: Tag = 'p', size = 'xs', role, className = '', testId, children } = props
  return (
    <Tag role={role} className={`${size === 'sm' ? 'text-sm' : 'text-xs'} text-ink-faint ${className}`.trim()} data-testid={testId}>
      {children}
    </Tag>
  )
}
