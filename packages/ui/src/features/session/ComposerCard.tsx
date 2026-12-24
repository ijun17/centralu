import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react'
import { IconButton } from '../../components/IconButton.jsx'
import { SendIcon } from '../../components/icons.jsx'
import { useShortcut } from '../../app/shortcut.js'
import { useStore } from '../../store/store.js'
import { droppedPiece, insertAtCaret, type DroppedText } from './dragLink.js'

export function ComposerCard({
  takes,
  onDrop,
  onKeyDown,
  strip,
  children,
}: {
  takes: (types: readonly string[]) => boolean
  onDrop: (dt: DataTransfer) => void
  onKeyDown?: KeyboardEventHandler
  strip?: ReactNode
  children: ReactNode
}) {
  const [dragging, setDragging] = useState(false)
  return (
    <div
      className={`relative rounded-md border bg-surface-raised transition-colors focus-within:border-line-strong ${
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
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        onDrop(e.dataTransfer)
      }}
      onKeyDown={onKeyDown}
      data-testid="input-dropzone"
      data-composer-card
    >
      {strip}
      <div className="flex items-end gap-2 px-3 py-2">{children}</div>
    </div>
  )
}

export const BOX_TEXT = 'max-h-40 min-h-[22px] flex-1 resize-none bg-transparent text-md leading-body text-ink placeholder:text-ink-faint focus:outline-none'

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
      <SendIcon />
    </IconButton>
  )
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
