import { useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { DraftSecrets } from './attachments.jsx'
import { isTextDrag } from './dragLink.js'
import { SecretEntryRow, type SecretEntering } from './SecretEntryRow.jsx'

export type ReplySecrets = DraftSecrets & { entering: SecretEntering }

export function useSecretRow(inputRef: RefObject<HTMLTextAreaElement | null>, secrets: ReplySecrets | undefined) {
  const [opened, setOpened] = useState(0)
  const pressedIn = useRef<EventTarget | null>(null)
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (!e.repeat) pressedIn.current = e.target
    else if (e.target !== pressedIn.current && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
  const heldKeyStays = {
    onKeyDownCapture,
    onBlurCapture: () => {
      pressedIn.current = null
    },
  }
  const thenWrite = <A extends unknown[]>(act: (...a: A) => void) => (...a: A) => {
    act(...a)
    inputRef.current?.focus()
  }
  const takesDrop = (dt: DataTransfer, on: EventTarget): boolean => !secrets?.entering.entry || on === inputRef.current || !isTextDrag(dt.types)
  if (!secrets) return { heldKeyStays, takesDrop, thenWrite, open: undefined, marks: undefined, row: null }
  const { held, remove, entering } = secrets
  return {
    heldKeyStays,
    takesDrop,
    thenWrite,
    open: () => {
      entering.open()
      setOpened((n) => n + 1)
    },
    marks: { held, remove: thenWrite(remove) },
    row: <SecretEntryRow {...entering} add={thenWrite(entering.add)} close={thenWrite(() => entering.change(null))} opened={opened} />,
  }
}
