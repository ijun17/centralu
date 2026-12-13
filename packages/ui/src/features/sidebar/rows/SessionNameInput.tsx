import { useRef, useState } from 'react'
import { isPlainEnter, isPlainEscape } from '../../../app/keys.js'
import { ROW_PAD } from '../layout.js'

export function SessionNameInput({
  id,
  initial,
  onDone,
}: {
  id: string
  initial: string
  onDone: (name: string) => void
}) {
  const [text, setText] = useState(initial)
  const done = useRef(false)
  const selected = useRef(false)
  const finish = (name: string) => {
    if (done.current) return
    done.current = true
    onDone(name.trim())
  }

  return (
    <input
      autoFocus
      className={`w-full rounded-md bg-surface-hover/40 py-1.5 ${ROW_PAD} pr-3 text-md text-ink outline-none`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => {
        if (selected.current) return
        selected.current = true
        e.currentTarget.select()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (isPlainEnter(e.nativeEvent)) finish(text)
        else if (isPlainEscape(e.nativeEvent)) finish(initial)
      }}
      onBlur={(e) => {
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
