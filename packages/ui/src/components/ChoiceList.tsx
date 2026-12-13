import { Button } from './Button.js'

export function ChoiceList({
  choices,
  label,
  picked = null,
  locked = false,
  onPick,
  testId,
}: {
  choices: readonly string[]
  label: string
  picked?: number | null
  locked?: boolean
  onPick: (choice: string) => void
  testId?: string
}) {
  return (
    <div className="flex flex-col gap-1.5 pt-2" data-testid={testId}>
      <span key={label} className="cc-setup-swap text-xs text-ink-muted" data-testid={testId && `${testId}-label`}>
        {label}
      </span>
      <ol className="flex flex-col gap-1" aria-label={label}>
        {choices.map((c, i) => (
          <li key={c}>
            <Button
              variant="choice"
              size="lg"
              disabled={locked}
              aria-pressed={locked ? picked === i : undefined}
              className="flex w-full items-baseline gap-2 text-left"
              onClick={() => onPick(c)}
              data-testid={testId && `${testId}-${i + 1}`}
            >
              <span className="min-w-[0.85em] text-xs tabular-nums text-ink-faint">{i + 1}.</span>
              <span className="min-w-0 break-words">{c}</span>
            </Button>
          </li>
        ))}
      </ol>
    </div>
  )
}
