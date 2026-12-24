import { useCallback, useState } from 'react'
import { withMailFiles } from '@cc/protocol/client'
import { withUnsentReply } from '../../store/patch.js'
import { EMPTY_REPLY, useStore, type ChatAttachment, type ReplyDraft, type SecretEntry } from '../../store/store.js'
import { useFileAttach } from './FileAttach.jsx'
import { EMPTY_ENTRY, secretReady, shownName } from './secretEntry.js'

export type MailReply = {
  mailId: string
  sessionId: string | null
  send: (text: string) => Promise<boolean>
}

export function useReply({ mailId, sessionId, send }: MailReply) {
  const draft = useStore((s) => s.replyDrafts[mailId] ?? EMPTY_REPLY)
  const patch = useCallback(
    (next: (prev: ReplyDraft) => Partial<ReplyDraft>) => {
      const s = useStore.getState()
      const prev = s.replyDrafts[mailId] ?? EMPTY_REPLY
      s.setReplyDraft(mailId, { ...prev, ...next(prev) })
    },
    [mailId],
  )
  const setText = useCallback((next: string | ((prev: string) => string)) => patch(({ text }) => ({ text: typeof next === 'function' ? next(text) : next })), [patch])
  const changeFiles = useCallback((next: (prev: ChatAttachment[]) => ChatAttachment[]) => patch(({ attachments }) => ({ attachments: next(attachments) })), [patch])
  const attach = useFileAttach(sessionId ?? '', `mail:${mailId}`, draft.attachments, changeFiles)
  const { entry } = draft
  const change = useCallback((next: SecretEntry | null) => patch(() => ({ entry: next })), [patch])
  const add = () => {
    if (!entry || !secretReady(entry)) return
    const name = shownName(entry)
    patch(({ secrets }) => ({ entry: null, secrets: [...secrets.filter((s) => s.name !== name), { name, file: crypto.randomUUID().replaceAll('-', ''), value: entry.value }] }))
  }
  const removeSecret = useCallback((name: string) => patch(({ secrets }) => ({ secrets: secrets.filter((s) => s.name !== name) })), [patch])
  const [sending, setSending] = useState(false)
  const onSend = (words: string) => {
    if (entry?.value) return useStore.getState().setToast('Press Add for the secret or close its row, then send')
    const { attachments, secrets } = draft
    setSending(true)
    patch(() => EMPTY_REPLY)
    void (async () => {
      const saved = sessionId === null || secrets.length === 0 ? [] : await useStore.getState().saveSecrets(sessionId, secrets)
      const ok = saved !== null && (await send(withMailFiles(words, { attachments, secrets: saved }).trim()))
      setSending(false)
      if (!ok) patch((since) => withUnsentReply(since, { text: words, attachments, secrets }))
    })()
  }
  return {
    text: draft.text,
    setText,
    files: sessionId === null ? undefined : attach,
    secrets: sessionId === null ? undefined : { held: draft.secrets, remove: removeSecret, entering: { entry, open: () => change(entry ?? EMPTY_ENTRY), change, add } },
    onSend,
    sending,
    label: 'Your reply',
    placeholder: 'Reply',
    testId: 'mail-reply',
    sendTestId: 'mail-send',
  }
}
