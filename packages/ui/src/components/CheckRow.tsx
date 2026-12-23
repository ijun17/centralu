import type { ReactNode } from 'react'

export function CheckRow({
  checked,
  onChange,
  danger = false,
  disabled = false,
  hint,
  title,
  testId,
  children,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  danger?: boolean
  disabled?: boolean
  hint?: ReactNode
  title?: string
  testId: string
  children: ReactNode
}) {
  const destroys = danger && checked
  return (
    <label
      className={`flex items-start gap-2 text-xs transition-colors ${
        disabled ? 'cursor-default text-ink-faint' : destroys ? 'cursor-pointer text-danger' : 'cursor-pointer text-ink-muted hover:text-ink'
      }`}
      title={title}
      data-testid={testId}
    >
      <input
        type="checkbox"
        className={`mt-0.5 ${destroys ? 'accent-danger' : 'accent-ink-muted'}`}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0">
        {children}
        {hint && <span className="mt-0.5 block text-2xs break-words text-ink-faint">{hint}</span>}
      </span>
    </label>
  )
}
