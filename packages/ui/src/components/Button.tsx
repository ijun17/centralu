import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

/**
 * A framed text button; the variants and sizes are in docs/design-system.md §11. `subtle` sits in a line of reading
 * (a conversation row's Stop) as dim as the text around it; `danger` is the only chromatic button.
 *
 * `shape="pill"` is the capsule action of a waiting row or card (Allow, Deny, Continue, Done, Answer; #1160, owner
 * 2026-10-18): one size of its own, a `keyHint` before the label, and under the pointer a fill instead of the frame's
 * brighter edge, as every capsule (§6, §10).
 *
 * `className` is for placement only: a colour or size there competes with the variant's, and Tailwind picks by the
 * order of the generated CSS, not of the attribute, so add a variant here instead. Hover reacts only while enabled
 * (a disabled button that brightens looks pressable); disabled is the 50% fade (§10).
 */
export const BUTTON_VARIANTS = ['primary', 'secondary', 'quiet', 'subtle', 'danger', 'ghost', 'choice'] as const
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number]
export const BUTTON_SIZES = ['xs', 'sm', 'md', 'lg'] as const
export type ButtonSize = (typeof BUTTON_SIZES)[number]
export const BUTTON_SHAPES = ['frame', 'pill'] as const
export type ButtonShape = (typeof BUTTON_SHAPES)[number]

/** Each variant at rest, what brightens its ink under the pointer, and what the pointer does to its edge or fill */
const VARIANT: Record<ButtonVariant, { rest: string; ink?: string; hover?: string }> = {
  primary: { rest: 'border border-line text-ink', hover: 'enabled:hover:border-line-strong' },
  secondary: { rest: 'border border-line text-ink', hover: 'enabled:hover:border-line-strong' },
  quiet: { rest: 'border border-line text-ink-muted', ink: 'enabled:hover:text-ink', hover: 'enabled:hover:border-line-strong' },
  subtle: { rest: 'border border-line text-ink-faint', ink: 'enabled:hover:text-ink', hover: 'enabled:hover:border-line-strong' },
  danger: { rest: 'border border-line-strong bg-danger-bg text-danger', hover: 'enabled:hover:border-danger' },
  ghost: { rest: 'text-ink-faint', ink: 'enabled:hover:text-ink' },
  // Its hover is a fill already, the same on a pill
  choice: { rest: 'border border-line-strong text-ink aria-pressed:bg-surface-selected aria-pressed:disabled:opacity-100', hover: 'enabled:hover:bg-surface-selected' },
}

const SIZE: Record<ButtonSize, string> = {
  xs: 'px-1.5 text-2xs',
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-3 py-1 text-sm',
  lg: 'px-3 py-1.5 text-sm',
}

const PILL = 'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs'

/** The classes of a button's look, for the rare element that must look like one without being a `<button>` */
export function buttonClass({
  variant = 'secondary',
  size = 'md',
  shape = 'frame',
  onRaised = false,
}: { variant?: ButtonVariant; size?: ButtonSize; shape?: ButtonShape; onRaised?: boolean } = {}): string {
  const { rest, ink = '', hover = '' } = VARIANT[variant]
  const fill = variant === 'primary' ? (onRaised ? 'bg-surface-floor' : 'bg-surface-raised') : ''
  const look = shape === 'pill' ? `${PILL} ${variant === 'choice' ? hover : 'enabled:hover:bg-surface-hover'}` : `rounded-md ${hover} ${SIZE[size]}`
  return `transition disabled:opacity-50 ${rest} ${ink} ${fill} ${look}`.replace(/\s+/g, ' ').trim()
}

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  variant?: ButtonVariant
  /** A frame's size; a pill has one size */
  size?: ButtonSize
  shape?: ButtonShape
  /** A pill's key, before the label (`<Kbd live>y</Kbd>`); kept while busy */
  keyHint?: ReactNode
  /** Sits on a raised card: `primary` fills with the floor so it still reads as a button */
  onRaised?: boolean
  /** The action is running: disabled (a second press would start it twice), `busyText` in place of the label */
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
