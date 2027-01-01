import type { ReactNode } from 'react'
import { FieldLabel } from '../../components/TextField.jsx'
import { SettingsSelect } from '../settings/OtherChoice.jsx'

export function PickField({ label, hint, value, onPick, testId, children }: { label: string; hint?: string | undefined; value: string; onPick: (value: string) => void; testId: string; children: ReactNode }) {
  return (
    <label className="cc-fade block min-w-28 flex-1">
      <FieldLabel hint={hint}>{label}</FieldLabel>
      <SettingsSelect tone="compact" className="w-full" value={value} onChange={(e) => onPick(e.target.value)} data-testid={testId}>
        {children}
      </SettingsSelect>
    </label>
  )
}
