import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { EMPTY_DRAFT, useStore } from '../../store/store.js'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag } from './dragLink.js'

export type MailReply = { mailId: string; send: (text: string) => Promise<boolean> }

export const ReplyBox = memo(function ReplyBox({ mode }: { mode: MailReply }) {
  const { mailId, send } = mode
  const text = useStore((s) => (s.replyDrafts[mailId] ?? EMPTY_DRAFT).text)
  const setText = useCallback(
    (next: string | ((prev: string) => string)) => {
      const s = useStore.getState()
      const prev = (s.replyDrafts[mailId] ?? EMPTY_DRAFT).text
      s.setReplyDraft(mailId, { text: typeof next === 'function' ? next(prev) : next, attachments: [] })
    },
    [mailId],
  )
  const sendKey = useSendKey()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const [replying, setReplying] = useState(false)

  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text])

  const acceptDrop = (dt: DataTransfer) => {
    const dropped = isTextDrag([...dt.types]) && droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (dropped) insertDropped(dropped)
    return !!dropped
  }

  return (
    <form
      className="border-t border-line-chrome px-conversation py-3"
      onSubmit={(e) => {
        e.preventDefault()
        const words = text.trim()
        if (!words || replying) return
        setReplying(true)
        void send(words).then((ok) => {
          setReplying(false)
          if (ok) setText('')
        })
      }}
    >
      <ComposerCard takes={(types) => composerTakes(types, true)} onDrop={acceptDrop}>
        <textarea
          ref={inputRef}
          className={BOX_TEXT}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => sendKey(e) && e.currentTarget.form?.requestSubmit()}
          placeholder="Reply"
          aria-label="Your reply"
          data-testid="mail-reply"
        />
        <SendButton disabled={!text.trim() || replying} testId="mail-send" />
      </ComposerCard>
    </form>
  )
})
