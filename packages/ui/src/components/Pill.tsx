import type { HTMLAttributes, MouseEventHandler, ReactNode } from 'react'

export const PILL_EDGES = ['quiet', 'live', 'solid', 'dashed'] as const
type PillEdge = (typeof PILL_EDGES)[number]
export const PILL_TONES = ['signal', 'bright', 'ink', 'muted', 'faint'] as const
type PillTone = (typeof PILL_TONES)[number]
export const PILL_SIZES = ['bar', 'label', 'line'] as const
type PillSize = (typeof PILL_SIZES)[number]

const EDGE: Record<PillEdge, string> = {
  quiet: 'border-solid border-line',
  live: 'border-solid border-line-strong',
  solid: 'border-solid border-ink-signal',
  dashed: 'border-dashed border-ink-signal',
}

const EDGE_TONE: Record<PillEdge, PillTone> = { quiet: 'muted', live: 'ink', solid: 'ink', dashed: 'bright' }

const TONE: Record<PillTone, string> = {
  signal: 'signal',
  bright: 'text-ink-signal [text-shadow:none]',
  ink: 'text-ink [text-shadow:none]',
  muted: 'text-ink-muted [text-shadow:none]',
  faint: 'text-ink-faint [text-shadow:none]',
}

const SIZE: Record<PillSize, string> = {
  bar: 'h-7 gap-1.5 px-2.5 text-xs leading-none',
  label: 'px-2 py-px text-2xs font-medium',
  line: 'gap-1.5 px-2.5 py-0.5 text-2xs',
}

function pillClass({
  edge = 'quiet',
  size = 'bar',
  tone,
  pressable = false,
}: { edge?: PillEdge; size?: PillSize; tone?: PillTone; pressable?: boolean } = {}): string {
  const fill = size === 'bar' && edge !== 'dashed' ? 'bg-surface-hover/30' : ''
  return [
    'items-center rounded-full border transition-colors',
    size === 'line' ? 'inline-flex min-w-0 break-words' : 'flex shrink-0 whitespace-nowrap',
    SIZE[size],
    EDGE[edge],
    fill,
    TONE[tone ?? EDGE_TONE[edge]],
    pressable ? 'hover:bg-surface-hover/60' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

type Common = {
  edge?: PillEdge
  size?: PillSize
  tone?: PillTone
  children: ReactNode
  className?: string
}

export function Pill({
  edge = 'quiet',
  size = 'bar',
  tone,
  onClick,
  className = '',
  children,
  ...rest
}: Common & { onClick?: MouseEventHandler<HTMLButtonElement> } & Omit<HTMLAttributes<HTMLElement>, 'onClick' | 'className' | 'children'>) {
  const cls = `${pillClass({ edge, size, tone, pressable: !!onClick })} ${className}`.trim()
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick} {...rest}>
        {children}
      </button>
    )
  }
  return (
    <span className={cls} {...rest}>
      {children}
    </span>
  )
}
