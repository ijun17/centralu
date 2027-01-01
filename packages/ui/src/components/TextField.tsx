import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'

export const TEXT_INPUT_SIZES = ['xs', 'sm', 'md'] as const
export const TEXT_INPUT_TEXTS = ['xs', 'sm'] as const
export const TEXT_INPUT_FONTS = ['body', 'mono'] as const
export const TEXT_INPUT_SURFACES = ['floor', 'raised', 'side'] as const

export type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  size?: (typeof TEXT_INPUT_SIZES)[number]
  text?: (typeof TEXT_INPUT_TEXTS)[number]
  font?: (typeof TEXT_INPUT_FONTS)[number]
  surface?: (typeof TEXT_INPUT_SURFACES)[number]
  invalid?: boolean
}

const PAD = { xs: 'px-1.5 py-0.5', sm: 'px-2 py-1', md: 'px-2 py-1.5' } as const
const FONT = { body: '', mono: 'font-mono' } as const

export function textInputClass({
  size = 'md',
  text = 'xs',
  font = 'body',
  surface = 'floor',
  invalid = false,
}: Pick<TextInputProps, 'size' | 'text' | 'font' | 'surface' | 'invalid'> = {}): string {
  return [
    'rounded-md border text-ink placeholder:text-ink-faint focus:outline-none disabled:opacity-50',
    invalid ? 'border-danger' : 'border-line focus:border-line-strong',
    surface === 'raised' ? 'bg-surface-raised' : surface === 'side' ? 'bg-surface-side' : 'bg-surface-floor',
    PAD[size],
    text === 'sm' ? 'text-sm' : 'text-xs',
    FONT[font],
  ]
    .filter(Boolean)
    .join(' ')
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { size, text, font, surface, invalid = false, className = '', type = 'text', 'aria-invalid': ariaInvalid, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={`${textInputClass({ size, text, font, surface, invalid })} ${className}`.trim()}
      {...rest}
      aria-invalid={invalid || ariaInvalid || undefined}
    />
  )
})

export function FieldLabel({ hint, children }: { hint?: ReactNode; children: ReactNode }) {
  return (
    <span className="mb-1 block text-2xs text-ink-muted">
      {children}
      {hint && <span className="text-ink-faint"> · {hint}</span>}
    </span>
  )
}

export function TextArea({ label, ...rest }: { label: ReactNode } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'>) {
  return (
    <label className="block">
      <FieldLabel>{label}</FieldLabel>
      <textarea rows={3} className={`${textInputClass({ text: 'sm' })} block w-full resize-none`} {...rest} />
    </label>
  )
}

export const TextField = forwardRef<
  HTMLInputElement,
  TextInputProps & {
    label: ReactNode
    hint?: ReactNode
    error?: ReactNode
    errorTestId?: string
    fieldClassName?: string
  }
>(function TextField({ label, hint, error, errorTestId, fieldClassName = '', className = '', ...input }, ref) {
  const errorId = useId()
  const hasError = error !== undefined && error !== null && error !== false
  return (
    <label className={`block ${fieldClassName}`.trim()}>
      <FieldLabel hint={hint}>{label}</FieldLabel>
      <TextInput
        ref={ref}
        className={`w-full ${className}`.trim()}
        aria-describedby={hasError ? errorId : undefined}
        aria-invalid={hasError || undefined}
        {...input}
      />
      {hasError && (
        <span id={errorId} className="mt-1 block text-xs leading-body text-ink-muted" data-testid={errorTestId}>
          {error}
        </span>
      )}
    </label>
  )
})
