import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { EMPTY_DRAFT, useStore } from '../../store/store.js'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag } from './dragLink.js'

/**
 * What a mail's reply box sends to: the mail, its draft the mail's (`replyDrafts`), the words as the mail's reply (on mail with
 * choices, picking none, `replyMode`); `send` says whether the host took it, and a refused reply stays in the box.
 */
export type MailReply = { mailId: string; send: (text: string) => Promise<boolean> }

/**
 * A mail's reply box, under the mail in the Inbox's pane (`MailView`). Words only, as the mail's reply: none of the session
 * composer's parts (attachments, completion, recall, GUI commands, waking the session, its footer, its focus request, the approval
 * card's keys), and a dropped text or link goes in at the caret, never a file. Its draft is the mail's and is read here, so typing
 * redraws this box alone (docs/state-management.md).
 */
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
  // Send waits for the host's answer, which decides whether the words leave the box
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
          // What was refused stays in the box, with the host's words in the toast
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
