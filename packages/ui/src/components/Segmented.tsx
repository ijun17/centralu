import { useRef, type KeyboardEvent, type ReactNode } from 'react'

export type SegmentedOption<T extends string> = {
  value: T
  label: ReactNode
  testId?: string
  title?: string
  disabled?: boolean
  dim?: boolean
}

const SIZE = { sm: 'px-2 py-0.5 text-xs', md: 'px-2.5 py-1 text-sm' } as const
const LOOK = {
  apart: {
    on: 'border-ink-muted bg-surface-hover/40 text-ink',
    off: 'border-line text-ink-muted enabled:hover:border-line-strong enabled:hover:text-ink disabled:opacity-50',
  },
  joined: { on: 'bg-surface-hover text-ink', off: 'text-ink-faint enabled:hover:text-ink-muted disabled:opacity-50' },
} as const
export const SEGMENTED_SIZES = ['sm', 'md'] as const satisfies readonly (keyof typeof SIZE)[]
export const SEGMENTED_LAYOUTS = ['row', 'column', 'wrap'] as const

export function segmentedTarget(disabled: readonly boolean[], from: number, key: string): number | null {
  const n = disabled.length
  const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0
  if (key === 'Home' || key === 'End') {
    const order = [...Array(n).keys()]
    if (key === 'End') order.reverse()
    const hit = order.find((i) => !disabled[i])
    return hit === undefined || hit === from ? null : hit
  }
  if (step === 0) return null
  for (let k = 1; k < n; k++) {
    const i = (((from + step * k) % n) + n) % n
    if (!disabled[i]) return i
  }
  return null
}

export function segmentedTabStop(values: readonly string[], disabled: readonly boolean[], value: string | null | undefined): number {
  const picked = values.indexOf(value ?? '')
  if (picked >= 0) return picked
  return Math.max(0, disabled.findIndex((d) => !d))
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  size = 'md',
  layout = 'row',
  joined = false,
  className = '',
  optionClassName = '',
  testId,
}: {
  label: string
  value: T | null | undefined
  options: readonly SegmentedOption<T>[]
  onChange: (value: T) => void
  size?: (typeof SEGMENTED_SIZES)[number]
  layout?: (typeof SEGMENTED_LAYOUTS)[number]
  joined?: boolean
  className?: string
  optionClassName?: string
  testId?: string
}) {
  const look = joined ? LOOK.joined : LOOK.apart
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const disabled = options.map((o) => !!o.disabled)
  const tabStop = segmentedTabStop(
    options.map((o) => o.value),
    disabled,
    value,
  )
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const to = segmentedTarget(disabled, from, e.key)
    if (to === null) return
    e.preventDefault()
    e.stopPropagation()
    refs.current[to]?.focus()
    onChange(options[to]!.value)
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`flex ${joined ? 'rounded-md border border-line p-px' : layout === 'column' ? 'flex-col gap-1' : layout === 'wrap' ? 'flex-wrap gap-1.5' : 'gap-1.5'} ${className}`}
      data-testid={testId}
    >
      {options.map((o, i) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={i === tabStop ? 0 : -1}
            disabled={o.disabled}
            title={o.title}
            data-testid={o.testId}
            onClick={() => {
              if (!on) onChange(o.value)
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={`transition-colors disabled:cursor-default ${
              joined ? 'rounded px-1.5 text-2xs leading-body' : `rounded-md border ${SIZE[size]}`
            } ${layout === 'column' ? 'text-left' : layout === 'wrap' ? 'whitespace-nowrap' : ''} ${on ? look.on : look.off} ${o.dim ? 'opacity-50' : ''} ${optionClassName}`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
