import { useState } from 'react'
import { Button } from './Button.js'
import { Fold } from './Fold.js'
import { usePresence } from './presence.js'

export type OtherChoice = { label: string; onPick: () => void }

export function ChoiceList({
  choices,
  label,
  picked = null,
  locked = false,
  onPick,
  other,
  testId,
}: {
  choices: readonly string[]
  label: string
  picked?: number | null
  locked?: boolean
  onPick: (choice: string) => void
  other?: OtherChoice
  testId?: string
}) {
  const otherRow = usePresence(!!other && !locked)
  const [answeredHere] = useState(!locked)
  const row = (words: string, n: number, pick: () => void, id: number | string) => (
    <Button
      variant="choice"
      size="lg"
      disabled={locked && !answeredHere}
      aria-disabled={locked || undefined}
      aria-pressed={locked ? picked === n - 1 : undefined}
      className="flex w-full items-baseline gap-2 text-left"
      onClick={() => {
        if (!locked) pick()
      }}
      data-testid={testId && `${testId}-${id}`}
    >
      <span className="min-w-[0.85em] text-xs tabular-nums text-ink-faint">{n}.</span>
      <span className="min-w-0 break-words">{words}</span>
    </Button>
  )
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <span key={label} className="cc-setup-swap text-xs text-ink-muted" data-testid={testId && `${testId}-label`}>
        {label}
      </span>
      <ol className="flex flex-col" aria-label={label}>
        {choices.map((c, i) => (
          <li key={c} className={i > 0 ? 'pt-1' : ''}>
            {row(c, i + 1, () => onPick(c), i + 1)}
          </li>
        ))}
        {other && otherRow.shown && (
          <li>
            <Fold open={!locked} className="pt-1">
              {row(other.label, choices.length + 1, other.onPick, 'other')}
            </Fold>
          </li>
        )}
      </ol>
    </div>
  )
}
