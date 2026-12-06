import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { IconButton } from '../../components/IconButton.jsx'
import { SendIcon } from '../../components/icons.jsx'
import { useShortcut } from '../../app/shortcut.js'
import { useStore } from '../../store/store.js'
import { droppedPiece, insertAtCaret, type DroppedText } from './dragLink.js'

/**
 * The input card of a box that sends what is typed, the session's composer and a mail's reply box: filled, so typing is on
 * another surface than reading, its border saying what is happening (line-strong on focus, ink-muted under a drag it takes)
 */
export function ComposerCard({ takes, onDrop, children }: { takes: (types: readonly string[]) => boolean; onDrop: (dt: DataTransfer) => void; children: ReactNode }) {
  const [dragging, setDragging] = useState(false)
  return (
    <div
      className={`relative flex items-end gap-2 rounded-md border bg-surface-raised px-3 py-2 transition-colors focus-within:border-line-strong ${
        dragging ? 'border-ink-muted' : 'border-line'
      }`}
      onDragEnter={(e) => {
        e.preventDefault()
        // Lit only for what it would take — a session dragged over it is the grid's (#286)
        if (takes(e.dataTransfer.types)) setDragging(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        // Also fired on entering a child
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        onDrop(e.dataTransfer)
      }}
      data-testid="input-dropzone"
      // The input card, which `SessionView` measures as the composer at rest (`restingHeight`): what is drawn above it comes and goes
      data-composer-card
    >
      {children}
    </div>
  )
}

/** The box's text field, one line that grows to its cap */
export const BOX_TEXT = 'max-h-40 min-h-[22px] flex-1 resize-none bg-transparent text-md leading-body text-ink placeholder:text-ink-faint focus:outline-none'

/** Send, the one place that names the send key */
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

/**
 * Text put into the box by the app, at the caret: `requestSelection` lands the caret in the commit of its text (docs/state-management.md
 * "Composer text and selection", #368), `insertDropped` puts a dropped link or text where the caret is, at the end when the field
 * does not show the box's text yet. `onCaret` hears where the caret goes.
 */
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
