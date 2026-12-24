import { useCallback, useState } from 'react'
import { withAttachmentPaths } from '@cc/protocol/client'
import { withUnsent } from '../../store/patch.js'
import { EMPTY_DRAFT, useStore, type ChatAttachment, type Draft } from '../../store/store.js'
import { useFileAttach } from './FileAttach.jsx'

export type MailReply = {
  mailId: string
  sessionId: string | null
  send: (text: string) => Promise<boolean>
}

export function useReply({ mailId, sessionId, send }: MailReply) {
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
  const [sending, setSending] = useState(false)
  const onSend = (words: string) => {
    const files = draft.attachments
    setSending(true)
    patch(() => EMPTY_DRAFT)
    void send(withAttachmentPaths(words, files).trim()).then((ok) => {
      setSending(false)
      if (!ok) patch((since) => withUnsent(since, words, files))
    })
  }
  return {
    text: draft.text,
    setText,
    files: sessionId === null ? undefined : attach,
    onSend,
    sending,
    label: 'Your reply',
    placeholder: 'Reply',
    testId: 'mail-reply',
    sendTestId: 'mail-send',
  }
}
