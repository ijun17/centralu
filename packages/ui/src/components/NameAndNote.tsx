import type { ReactElement } from 'react'

export const NOTE_PLACES = ['beside', 'end'] as const

const PLACE: Record<(typeof NOTE_PLACES)[number], string> = { beside: '', end: 'flex-1 justify-between' }

export function NameAndNote({
  note = 'beside',
  children,
}: {
  note?: (typeof NOTE_PLACES)[number]
  children: [name: ReactElement | false | null | undefined | '', note: ReactElement | false | null | undefined | '']
}) {
  return (
    <span className={`flex min-w-0 overflow-hidden [align-items:inherit] [gap:inherit] *:min-w-0 *:truncate *:first:max-w-full *:first:shrink-0 ${PLACE[note]}`} data-name-and-note>
      {children}
    </span>
  )
}
