import type { ReactNode } from 'react'
import { SettingsRow } from './SettingsLayout.jsx'

export function SettingSlider({
  label,
  hint,
  min,
  max,
  step,
  value,
  shown,
  onChange,
  testId,
}: {
  label: string
  hint?: ReactNode
  min: number
  max: number
  step: number
  value: number
  shown: string
  onChange: (value: number) => void
  testId: string
}) {
  return (
    <SettingsRow
      label={<label htmlFor={testId}>{label}</label>}
      hint={hint}
      control={
        <>
          <input
            id={testId}
            type="range"
            min={min}
            max={max}
            step={step}
            className="w-32 accent-ink-muted"
            data-testid={testId}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <span className="readout w-28 text-sm text-ink" data-testid={`${testId}-value`} aria-hidden>
            {shown}
          </span>
        </>
      }
    />
  )
}
