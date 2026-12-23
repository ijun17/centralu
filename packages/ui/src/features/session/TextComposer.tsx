import { useLayoutEffect, useRef } from 'react'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag } from './dragLink.js'

export function TextComposer({
  text,
  setText,
  onSend,
  label,
  placeholder,
  sending = false,
  disabled = false,
  testId,
  sendTestId,
}: {
  text: string
  setText: (next: string | ((prev: string) => string)) => void
  onSend: (words: string) => void
  label: string
  placeholder: string
  sending?: boolean
  disabled?: boolean
  testId: string
  sendTestId: string
}) {
  const sendKey = useSendKey()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const words = text.trim()
  const blocked = !words || sending || disabled

  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text])

  const acceptDrop = (dt: DataTransfer) => {
    const dropped = isTextDrag([...dt.types]) && droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (dropped) insertDropped(dropped)
  }

  return (
    <form
      className="border-t border-line-chrome px-conversation py-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked) onSend(words)
      }}
    >
      <ComposerCard takes={(types) => composerTakes(types, true)} onDrop={acceptDrop}>
        <textarea
          ref={inputRef}
          className={BOX_TEXT}
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => sendKey(e) && e.currentTarget.form?.requestSubmit()}
          placeholder={placeholder}
          aria-label={label}
          data-testid={testId}
        />
        <SendButton disabled={blocked} testId={sendTestId} />
      </ComposerCard>
    </form>
  )
}
