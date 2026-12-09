import { memo, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { EMPTY_DRAFT, useStore } from '../../store/store.js'
import type { ComposerDrop } from './Composer.jsx'
import type { ComposerMode } from './composerMode.js'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag } from './dragLink.js'

/**
 * A mail's reply box: under the sender's conversation in a pane (`SessionPane` composer "reply") or under a mail alone (`MailView`).
 * Words only, as the mail's reply: none of the session composer's parts (attachments, completion, recall, GUI commands, waking the
 * session, its footer, its focus request, the approval card's keys), and a dropped text or link goes in at the caret, never a
 * file. Its draft is the mail's and is read here, so typing redraws this box alone (docs/state-management.md).
 */
export const ReplyBox = memo(function ReplyBox({
  mode,
  framed = true,
  dropRef,
}: {
  mode: Extract<ComposerMode, { kind: 'reply' }>
  framed?: boolean
  /** What a drop on the pane around it hands over (#116), as to the session's composer */
  dropRef?: Ref<ComposerDrop>
}) {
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

  const insert = (uri: string, plain: string): boolean => {
    const dropped = droppedText(uri, plain)
    if (dropped) insertDropped(dropped)
    return !!dropped
  }
  const acceptDrop = (dt: DataTransfer) => isTextDrag([...dt.types]) && insert(dt.getData('text/uri-list'), dt.getData('text/plain'))
  useImperativeHandle(dropRef, () => ({ accept: async (dt) => acceptDrop(dt), acceptAppLink: (drop) => insert(drop.uri, drop.text) }))

  return (
    <form
      className={`px-conversation py-3 ${framed ? 'border-t border-line-chrome' : ''}`}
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
