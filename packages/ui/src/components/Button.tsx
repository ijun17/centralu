import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

export const BUTTON_VARIANTS = ['primary', 'secondary', 'danger', 'danger-quiet', 'ghost', 'choice'] as const
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number]
export const BUTTON_SIZES = ['xs', 'sm', 'md', 'lg'] as const
export type ButtonSize = (typeof BUTTON_SIZES)[number]
export const BUTTON_SHAPES = ['frame', 'pill', 'answer'] as const
export type ButtonShape = (typeof BUTTON_SHAPES)[number]

const VARIANT: Record<ButtonVariant, { rest: string; ink?: string; hover?: string }> = {
  primary: { rest: 'border border-line text-ink', hover: 'enabled:hover:border-line-strong' },
  secondary: { rest: 'border border-line text-ink-muted aria-pressed:border-ink-muted aria-pressed:bg-surface-hover/40 aria-pressed:text-ink', ink: 'enabled:hover:text-ink', hover: 'enabled:hover:border-line-strong enabled:hover:aria-pressed:border-ink-muted' },
  danger: { rest: 'border border-transparent bg-(--danger-fill) text-white', hover: 'enabled:hover:bg-(--danger-fill-hover)' },
  'danger-quiet': { rest: 'border border-transparent text-ink-faint enabled:focus-visible:bg-(--danger-fill) enabled:focus-visible:text-white', ink: 'enabled:hover:text-white', hover: 'enabled:hover:bg-(--danger-fill)' },
  ghost: { rest: 'text-ink-faint aria-pressed:bg-surface-hover aria-pressed:text-ink', ink: 'enabled:hover:text-ink', hover: 'enabled:hover:bg-surface-hover/60 enabled:hover:aria-pressed:bg-surface-hover' },
  choice: { rest: 'border border-line-strong text-ink aria-pressed:bg-surface-selected aria-disabled:opacity-50 aria-pressed:aria-disabled:opacity-100 aria-pressed:disabled:opacity-100', hover: 'enabled:not-aria-disabled:hover:bg-surface-selected' },
}

const SIZE: Record<ButtonSize, string> = {
  xs: 'px-1.5 text-2xs',
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-3 py-1 text-sm',
  lg: 'px-3 py-1.5 text-sm',
}

const PILL = 'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs'
const ANSWER = 'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-ink-muted transition-colors enabled:hover:bg-surface-hover enabled:hover:text-ink disabled:opacity-50'

export function buttonClass({
  variant = 'secondary',
  size = 'md',
  shape = 'frame',
  onRaised = false,
}: { variant?: ButtonVariant; size?: ButtonSize; shape?: ButtonShape; onRaised?: boolean } = {}): string {
  if (shape === 'answer') return ANSWER
  const { rest, ink = '', hover = '' } = VARIANT[variant]
  const fill = variant === 'primary' ? (onRaised ? 'bg-surface-floor' : 'bg-surface-raised') : ''
  const look = shape === 'pill' ? `${PILL} ${variant === 'choice' || variant === 'danger' || variant === 'danger-quiet' ? hover : 'enabled:hover:bg-surface-hover'}` : `rounded-md ${hover} ${SIZE[size]}`
  return `transition disabled:opacity-50 ${rest} ${ink} ${fill} ${look}`.replace(/\s+/g, ' ').trim()
}

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  variant?: ButtonVariant
  size?: ButtonSize
  shape?: ButtonShape
  keyHint?: ReactNode
  onRaised?: boolean
  busy?: boolean
  busyText?: ReactNode
  type?: 'button' | 'submit'
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', shape = 'frame', keyHint, onRaised = false, busy = false, busyText, type = 'button', disabled, className = '', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`${buttonClass({ variant, size, shape, onRaised })} ${className}`.trim()}
      {...rest}
    >
      {keyHint}
      {busy && busyText !== undefined ? busyText : children}
    </button>
  )
})
