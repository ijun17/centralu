import { MAIL_SECRET_MAX_CHARS, displayName } from '@cc/protocol/client'
import type { SecretEntry } from '../../store/store.js'

export const EMPTY_ENTRY: SecretEntry = { name: '', value: '' }

const LINE_BREAK = /\r\n|\r|\n/

export const holdsLines = (value: string): boolean => LINE_BREAK.test(value)

export function linesHeld(value: string): string {
  const lines = value.split(LINE_BREAK)
  const count = lines.at(-1) === '' ? lines.length - 1 : lines.length
  return count === 1 ? '1 line and a line break' : `${count} lines`
}

export function pastedInto(value: string, at: { start: number; end: number }, pasted: string): string | null {
  if (holdsLines(value)) return pasted
  return holdsLines(pasted) ? value.slice(0, at.start) + pasted + value.slice(at.end) : null
}

export const secretRefusal = ({ value }: SecretEntry): string | null =>
  value.length > MAIL_SECRET_MAX_CHARS ? `A secret can hold at most ${MAIL_SECRET_MAX_CHARS.toLocaleString('en-US')} characters.` : null

export const shownName = ({ name }: SecretEntry): string => displayName(name)

export const secretReady = (entry: SecretEntry): boolean => shownName(entry) !== '' && entry.value !== '' && secretRefusal(entry) === null
