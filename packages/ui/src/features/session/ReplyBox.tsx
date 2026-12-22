import { memo, useCallback, useState } from 'react'
import { EMPTY_DRAFT, useStore } from '../../store/store.js'
import { TextComposer } from './TextComposer.jsx'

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
  const [replying, setReplying] = useState(false)

  return (
    <TextComposer
      text={text}
      setText={setText}
      onSend={(words) => {
        setReplying(true)
        void send(words).then((ok) => {
          setReplying(false)
          if (ok) setText('')
        })
      }}
      sending={replying}
      label="Your reply"
      placeholder="Reply"
      testId="mail-reply"
      sendTestId="mail-send"
    />
  )
})
