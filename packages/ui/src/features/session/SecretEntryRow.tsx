import { useEffect, useRef, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react'
import { MAIL_SECRET_NAME_MAX } from '@cc/protocol/client'
import { isPlainEnter, isPlainEscape } from '../../app/keys.js'
import { Button } from '../../components/Button.jsx'
import { Fold } from '../../components/Fold.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { CloseIcon } from '../../components/icons.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { EMPTY_ENTRY, holdsLines, linesHeld, pastedInto, secretReady, secretRefusal } from './secretEntry.js'
import { isTextDrag } from './dragLink.js'
import type { SecretEntry } from '../../store/store.js'

export type SecretEntering = {
  entry: SecretEntry | null
  open: () => void
  change: (next: SecretEntry | null) => void
  add: () => void
}

type RowActs = Omit<SecretEntering, 'entry' | 'open'> & { close: () => void }

export function SecretEntryRow({ entry, opened, ...acts }: RowActs & { entry: SecretEntry | null; opened: number }) {
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (opened > 0) nameRef.current?.focus()
  }, [opened])
  return (
    <Fold open={entry !== null}>
      <SecretFields entry={entry ?? EMPTY_ENTRY} nameRef={nameRef} {...acts} />
    </Fold>
  )
}

function SecretFields({ entry, nameRef, change, add, close }: RowActs & { entry: SecretEntry; nameRef: RefObject<HTMLInputElement | null> }) {
  const { name, value } = entry
  const refusal = secretRefusal(entry)
  const ready = secretReady(entry)
  const lines = holdsLines(value)

  const take = (e: ClipboardEvent<HTMLInputElement> | DragEvent<HTMLInputElement>, from: DataTransfer) => {
    const text = from.getData('text/plain')
    if (text === '') return
    e.stopPropagation()
    const { selectionStart, selectionEnd } = e.currentTarget
    const next = pastedInto(value, { start: selectionStart ?? value.length, end: selectionEnd ?? value.length }, text)
    if (next === null) return
    e.preventDefault()
    change({ name, value: next })
  }
  const staysHere = (e: DragEvent) => {
    if (!isTextDrag(e.dataTransfer.types)) return
    e.stopPropagation()
    if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
  }
  const keys = (e: KeyboardEvent) => {
    if (isPlainEscape(e.nativeEvent)) close()
    else if (isPlainEnter(e.nativeEvent) && e.target instanceof HTMLInputElement) {
      if (ready) add()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div className="px-3 pt-2.5" role="group" aria-label="Secret" onKeyDown={keys} onDrop={staysHere} data-testid="secret-row">
      <div className="flex flex-wrap items-center gap-1.5">
        <TextInput
          ref={nameRef}
          size="sm"
          surface="side"
          value={name}
          maxLength={MAIL_SECRET_NAME_MAX}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => change({ name: e.target.value, value })}
          placeholder="Name"
          aria-label="Name of the secret"
          className="min-w-24 flex-1"
          data-testid="secret-name"
        />
        <TextInput
          size="sm"
          surface="side"
          type={lines ? 'text' : 'password'}
          value={lines ? linesHeld(value) : value}
          readOnly={lines}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => change({ name, value: e.target.value })}
          onPaste={(e) => take(e, e.clipboardData)}
          onDrop={(e) => take(e, e.dataTransfer)}
          onKeyDown={(e) => {
            if (lines && (e.key === 'Backspace' || e.key === 'Delete')) change({ name, value: '' })
          }}
          title={lines ? 'Paste again to replace it' : undefined}
          placeholder="Value"
          aria-label="Value of the secret"
          invalid={refusal !== null}
          className="min-w-24 flex-1"
          data-testid="secret-value"
        />
        <Button size="sm" className="shrink-0" onClick={add} disabled={!ready} data-testid="secret-add">
          Add
        </Button>
        <IconButton label="Close" onClick={close} testId="secret-close" placement="top" align="right" className="shrink-0">
          <CloseIcon size={11} />
        </IconButton>
      </div>
      {refusal && (
        <p className="mt-1 text-xs text-ink-muted" role="alert" data-testid="secret-refusal">
          {refusal}
        </p>
      )}
    </div>
  )
}
