import { memo, useCallback, useState } from 'react'
import { withAttachmentPaths } from '@cc/protocol/client'
import { EMPTY_DRAFT, useStore, type ChatAttachment, type Draft } from '../../store/store.js'
import { useFileAttach } from './FileAttach.jsx'
import { TextComposer } from './TextComposer.jsx'

export type MailReply = {
  mailId: string
  sessionId: string | null
  send: (text: string) => Promise<boolean>
}

export const ReplyBox = memo(function ReplyBox({ mode, framed = true }: { mode: MailReply; framed?: boolean }) {
  const { mailId, sessionId, send } = mode
  const draft = useStore((s) => s.replyDrafts[mailId] ?? EMPTY_DRAFT)
  const patch = useCallback(
    (next: (prev: Draft) => Partial<Draft>) => {
      const s = useStore.getState()
      const prev = s.replyDrafts[mailId] ?? EMPTY_DRAFT
      s.setReplyDraft(mailId, { ...prev, ...next(prev) })
    },
    [mailId],
  )
  const setText = useCallback((next: string | ((prev: string) => string)) => patch(({ text }) => ({ text: typeof next === 'function' ? next(text) : next })), [patch])
  const change = useCallback((next: (prev: ChatAttachment[]) => ChatAttachment[]) => patch(({ attachments }) => ({ attachments: next(attachments) })), [patch])
  const attach = useFileAttach(sessionId ?? '', `mail:${mailId}`, draft.attachments, change)
  const [replying, setReplying] = useState(false)

  return (
    <TextComposer
      text={draft.text}
      setText={setText}
      files={sessionId === null ? undefined : attach}
      onSend={(words) => {
        const sent = draft.attachments
        setReplying(true)
        void send(withAttachmentPaths(words, sent).trim()).then((ok) => {
          setReplying(false)
          if (ok) patch(({ attachments }) => ({ text: '', attachments: attachments.filter((a) => !sent.includes(a)) }))
        })
      }}
      sending={replying}
      framed={framed}
      label="Your reply"
      placeholder="Reply"
      testId="mail-reply"
      sendTestId="mail-send"
    />
  )
})
