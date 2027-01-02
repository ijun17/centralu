import { useCallback, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEventHandler, type ReactNode, type RefObject, type SyntheticEvent } from 'react'
import { IconButton } from '../../components/IconButton.jsx'
import { SendIcon } from '../../components/icons.jsx'
import { useShortcut } from '../../app/shortcut.js'
import { useStore } from '../../store/store.js'
import { fitComposerHeight } from './composerFit.js'
import { droppedPiece, insertAtCaret, type DroppedText } from './dragLink.js'

export function ComposerCard({
  takes,
  onDrop,
  onKeyDown,
  strip,
  footer,
  buttons,
  children,
}: {
  takes: (types: readonly string[]) => boolean
  onDrop: (dt: DataTransfer, on: EventTarget) => void
  onKeyDown?: KeyboardEventHandler
  strip?: ReactNode
  footer?: ReactNode
  buttons: ReactNode
  children: ReactNode
}) {
  const [dragging, setDragging] = useState(false)
  return (
    <input-card
      className={`pointer-events-auto relative block rounded-bubble border bg-surface-raised shadow-(--card-shadow) transition-[border-color,box-shadow] duration-300 focus-within:border-line-strong motion-reduce:transition-none ${
        dragging ? 'border-ink-muted' : 'border-line'
      }`}
      onDragEnter={(e) => {
        e.preventDefault()
        if (takes(e.dataTransfer.types)) setDragging(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false)
      }}
      onDropCapture={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        onDrop(e.dataTransfer, e.target)
      }}
      onKeyDown={onKeyDown}
      data-testid="input-dropzone"
      data-composer-card=""
    >
      {strip}
      {children}
      <div className="@container flex items-center justify-end gap-1.5 pb-2.5 pl-3.5 pr-2.5">
        {footer}
        <input-buttons className="flex shrink-0 gap-px">{buttons}</input-buttons>
      </div>
    </input-card>
  )
}

export const BOX_TEXT = 'block max-h-40 min-h-[38px] w-full resize-none bg-transparent px-3.5 pb-1.5 pt-2.5 text-md leading-body text-ink placeholder:text-ink-faint focus:outline-none'

export function SendButton({ disabled, testId }: { disabled: boolean; testId: string }) {
  const sendWithModifierEnter = useStore((s) => s.prefs.sendWithModifierEnter)
  const sc = useShortcut()
  return (
    <IconButton
      type="submit"
      label={`Send (${sendWithModifierEnter ? sc('mod', 'Enter') : 'Enter'})`}
      disabled={disabled}
      testId={testId}
      placement="top"
      align="right"
      className="shrink-0"
    >
      <SendIcon size={18} />
    </IconButton>
  )
}

export function useTypedText(inputRef: RefObject<HTMLTextAreaElement | null>, text: string, setText: (next: (prev: string) => string) => void) {
  const [composed, setComposed] = useState<string | null>(null)
  if (composed !== null && !text.endsWith(composed)) setComposed(null)
  const value = composed ?? text
  const last = useRef({ value, start: 0, end: 0 })
  const see = (el: HTMLTextAreaElement) => {
    last.current = { value: el.value, start: el.selectionStart, end: el.selectionEnd }
  }
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    const { value: typed, start, end } = last.current
    const before = value.length - typed.length
    if (typed && before > 0 && value.endsWith(typed) && el === document.activeElement) el.setSelectionRange(start + before, end + before)
    see(el)
    fitComposerHeight(el)
  }, [value, inputRef])
  const typing = {
    value,
    onCompositionStart: () => setComposed(value),
    onCompositionEnd: () => setComposed(null),
    onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => see(e.currentTarget),
    onChange: ({ currentTarget: el }: ChangeEvent<HTMLTextAreaElement>) => {
      see(el)
      const typed = el.value
      setComposed((was) => (was === null ? null : typed))
      setText((prev) => (prev.endsWith(value) ? prev.slice(0, prev.length - value.length) : '') + typed)
    },
  }
  return { composing: composed !== null, typing }
}

export function useCaretInsert(
  inputRef: RefObject<HTMLTextAreaElement | null>,
  setText: (next: (prev: string) => string) => void,
  onCaret: (caret: number) => void = () => {},
) {
  const pending = useRef<{ text: string; caret: number } | null>(null)
  const requestSelection = (next: { text: string; caret: number }) => {
    pending.current = next
    onCaret(next.caret)
  }
  useLayoutEffect(() => {
    const next = pending.current
    pending.current = null
    const el = inputRef.current
    if (!next || !el || el.value !== next.text) return
    el.focus()
    el.setSelectionRange(next.caret, next.caret)
  })
  const insertDropped = useCallback(
    (dropped: DroppedText) => {
      const piece = droppedPiece(dropped)
      setText((prev) => {
        const el = inputRef.current
        const sel = el && el.value === prev ? [el.selectionStart, el.selectionEnd] : [prev.length, prev.length]
        const { text: next, caret } = insertAtCaret(prev, sel[0] ?? prev.length, sel[1] ?? prev.length, piece)
        pending.current = { text: next, caret }
        onCaret(caret)
        return next
      })
    },
    [inputRef, setText, onCaret],
  )
  return { requestSelection, insertDropped }
}
