import { useId, useState, type ReactNode } from 'react'
import { Switch } from '../../components/Switch.jsx'
import { SettingsRow } from './SettingsLayout.jsx'

export function SettingToggle({
  checked,
  onChange,
  label,
  hint,
  more,
  disabled = false,
  testId,
  className = '',
  children,
}: {
  checked: boolean
  onChange: (on: boolean) => void | Promise<unknown>
  label: ReactNode
  hint?: ReactNode
  more?: ReactNode
  disabled?: boolean
  testId?: string
  className?: string
  children?: ReactNode
}) {
  const id = useId()
  const [saving, setSaving] = useState(false)
  const change = (on: boolean) => {
    const pending = onChange(on)
    if (!pending) return
    setSaving(true)
    void Promise.resolve(pending)
      .catch(() => {})
      .finally(() => setSaving(false))
  }
  return (
    <SettingsRow
      className={className}
      label={
        <label htmlFor={id} className="cursor-pointer">
          {label}
        </label>
      }
      hint={hint}
      more={more}
      control={
        <>
          {children}
          <Switch id={id} data-testid={testId} checked={checked} disabled={disabled || saving} onChange={(e) => change(e.target.checked)} />
        </>
      }
    />
  )
}
