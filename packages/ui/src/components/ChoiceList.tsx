import { useState, type ReactNode, type Ref } from 'react'
import { Button } from './Button.js'
import { Fold } from './Fold.js'
import { PencilIcon } from './icons.js'
import { usePresence } from './presence.js'

export type OwnRow = { onPick: () => void; ref?: Ref<HTMLButtonElement> }

export function ChoiceList({
  choices,
  label,
  picked = null,
  locked = false,
  onPick,
  ownRow,
  ownWords = null,
  testId,
}: {
  choices: readonly string[]
  label: string
  picked?: number | null
  locked?: boolean
  onPick: (choice: string) => void
  ownRow?: OwnRow | undefined
  ownWords?: string | null
  testId?: string
}) {
  const asksOwn = usePresence(!!ownRow && !locked)
  const [answeredHere] = useState(!locked)
  const row = (mark: ReactNode, words: ReactNode, pressed: boolean, id: number | string, pick?: () => void) => (
    <Button
      variant="choice"
      size="lg"
      disabled={locked && !answeredHere}
      aria-disabled={locked || undefined}
      aria-pressed={locked ? pressed : undefined}
      className="flex w-full items-baseline gap-2 text-left"
      onClick={() => {
        if (!locked) pick?.()
      }}
      data-testid={testId && `${testId}-${id}`}
    >
      {mark}
      {words}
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
            {row(<span className="min-w-[0.85em] text-xs tabular-nums text-ink-faint">{i + 1}.</span>, <span className="min-w-0 break-words">{c}</span>, picked === i, i + 1, () => onPick(c))}
          </li>
        ))}
        {ownWords !== null ? (
          <li className="cc-fade pt-1">{row(<OwnMark />, <span className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">{ownWords}</span>, true, 'own-words')}</li>
        ) : (
          ownRow &&
          asksOwn.shown && (
            <li>
              <Fold open={!locked} className="pt-1">
                <Button ref={ownRow.ref} variant="ghost" size="lg" className="flex w-full items-center gap-2 border border-transparent text-left" onClick={ownRow.onPick} data-testid={testId && `${testId}-own`}>
                  <OwnMark />
                  Write my own answer
                </Button>
              </Fold>
            </li>
          )
        )}
      </ol>
    </div>
  )
}

const OwnMark = () => (
  <span className="flex min-w-[0.85em] shrink-0 self-center text-ink-muted">
    <PencilIcon />
  </span>
)
