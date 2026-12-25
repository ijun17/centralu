import { useRef, useState } from 'react'
import { isPlainEnter, isPlainEscape } from '../../../app/keys.js'
import { rowButton } from '../layout.js'

export type SessionDraft = { text: string; from: number; to: number }

export function SessionNameInput({
  id,
  initial,
  onDone,
  className = `${rowButton(true, 'pr-3')} outline-none`,
  draft = null,
  onDraft,
}: {
  id: string
  initial: string
  onDone: (name: string) => void
  className?: string
  draft?: SessionDraft | null
  onDraft?: (draft: SessionDraft) => void
}) {
  const [text, setText] = useState(draft?.text ?? initial)
  const done = useRef(false)
  const selected = useRef(false)
  const finish = (name: string) => {
    if (done.current) return
    done.current = true
    onDone(name.trim())
  }

  const keep = ({ value, selectionStart, selectionEnd }: HTMLInputElement) => onDraft?.({ text: value, from: selectionStart ?? value.length, to: selectionEnd ?? value.length })

  return (
    <input
      autoFocus
      className={className}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        keep(e.target)
      }}
      onFocus={(e) => {
        if (selected.current) return
        selected.current = true
        if (draft) e.currentTarget.setSelectionRange(draft.from, draft.to)
        else e.currentTarget.select()
      }}
      onSelect={(e) => keep(e.currentTarget)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (isPlainEnter(e.nativeEvent)) finish(text)
        else if (isPlainEscape(e.nativeEvent)) finish(initial)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.isConnected) return
        if (typeof document !== 'undefined' && !document.hasFocus()) {
          const field = e.currentTarget
          const latest = () => field.value
          window.addEventListener(
            'focus',
            () => setTimeout(() => {
              if (document.activeElement !== field) finish(latest())
            }, 0),
            { once: true },
          )
          return
        }
        finish(text)
      }}
      data-testid={`session-name-input-${id}`}
      spellCheck={false}
    />
  )
}
