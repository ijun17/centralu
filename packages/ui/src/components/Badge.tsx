import type { HTMLAttributes, ReactNode } from 'react'

export const BADGE_TONES = ['faint', 'muted', 'ink'] as const

export function Badge({
  as: Tag = 'span',
  readout = false,
  tone = 'faint',
  className = '',
  children,
  ...rest
}: {
  as?: 'span' | 'p' | 'div' | 'h2' | 'h3' | 'h4' | 'dt' | 'th' | 'legend'
  readout?: boolean
  tone?: (typeof BADGE_TONES)[number]
  className?: string
  children: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, 'className' | 'children'>) {
  const ink = tone === 'ink' ? 'text-ink' : tone === 'muted' ? 'text-ink-muted' : 'text-ink-faint'
  return (
    <Tag className={`${readout ? 'readout ' : ''}text-2xs uppercase ${ink} ${className}`.trim()} {...rest}>
      {children}
    </Tag>
  )
}
