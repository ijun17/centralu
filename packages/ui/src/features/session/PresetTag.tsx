import { useState } from 'react'
import type { PermissionPreset } from '@cc/protocol/client'
import { usePresence } from '../../components/presence.js'

export function PresetTag({
  preset,
  startedFromHub,
  testId,
}: {
  preset: PermissionPreset
  startedFromHub: boolean | undefined
  testId?: string
}) {
  const shown = !!startedFromHub && preset !== 'auto'
  const presence = usePresence(shown)
  const [word, setWord] = useState(preset)
  if (shown && word !== preset) setWord(preset)
  if (!presence.shown) return null
  return (
    <span
      className={`${presence.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'} shrink-0 rounded-md border border-line px-1 text-2xs leading-body text-ink-faint`}
      data-testid={testId}
      data-preset={word}
      title={`Started by a session on a linked computer; runs under ${word} permissions`}
    >
      {word}
    </span>
  )
}
