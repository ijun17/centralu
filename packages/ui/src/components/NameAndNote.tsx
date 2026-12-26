import type { ReactElement } from 'react'

export const NOTE_PLACES = ['beside', 'end'] as const

const PLACE: Record<(typeof NOTE_PLACES)[number], string> = { beside: '', end: 'flex-1 justify-between' }
const NOTE_FIRST = '*:min-w-0 *:truncate *:first:max-w-full *:first:shrink-0'
const NAME_FIRST = '*:first:min-w-0 *:first:truncate'
const KEPT_NOTE: typeof PLACE = { beside: 'max-w-36 shrink-0', end: 'w-36 max-w-[calc(100%-4.5rem)] shrink-[9999] basis-[max-content]' }

type Text = ReactElement | false | null | undefined | ''

export function NameAndNote({ note = 'beside', anyLength = false, children }: { note?: (typeof NOTE_PLACES)[number]; anyLength?: boolean; children: [name: Text, note: Text] }) {
  const [name, hint] = children
  return (
    <span className={`flex min-w-0 overflow-hidden [align-items:inherit] [gap:inherit] ${anyLength ? NAME_FIRST : NOTE_FIRST} ${PLACE[note]}`} data-name-and-note={anyLength ? 'any-length' : 'fixed'}>
      {name}
      {anyLength && hint ? <span className={`*:block *:truncate ${KEPT_NOTE[note]}`}>{hint}</span> : hint}
    </span>
  )
}
