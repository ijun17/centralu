import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { withMailFiles, type MailItem } from '@cc/protocol/client'
import { withUnsent, withUnsentReply, withUnsentSecrets } from '../../store/patch.js'
import { EMPTY_DRAFT, EMPTY_REPLY, useStore, type ChatAttachment, type Draft, type ReplyDraft, type SecretEntry } from '../../store/store.js'
import type { DraftSecrets } from './attachments.jsx'
import { useFileAttach } from './FileAttach.jsx'
import type { ReplySecrets } from './useSecretRow.jsx'
import { EMPTY_ENTRY, secretReady, shownName } from './secretEntry.js'

export const emptyDraft = (mailId: string, s = useStore.getState()): boolean =>
  !s.replyDrafts[mailId] && !s.uploading[`mail:${mailId}`]

function patchReply(mail: MailItem, next: (prev: ReplyDraft) => Partial<ReplyDraft>): void {
  const { replyDrafts, setReplyDraft } = useStore.getState()
  const prev = replyDrafts[mail.id] ?? { ...EMPTY_REPLY, waited: mail.needsReply }
  setReplyDraft(mail.id, { ...prev, ...next(prev) })
}

export async function giveReply(mail: MailItem, { text, attachments, secrets }: Draft & { secrets: DraftSecrets['held'] }): Promise<boolean> {
  const { saveSecrets, answerMail } = useStore.getState()
  const { sessionId } = mail.sender
  const saved = sessionId === null || secrets.length === 0 ? [] : await saveSecrets(sessionId, secrets)
  return saved !== null && answerMail(mail.id, withMailFiles(text, { attachments, secrets: saved }).trim(), mail.choices ? 0 : undefined)
}

function heldBack(why: string | false): boolean {
  if (why) useStore.getState().setToast(why)
  return why !== false
}

const secretNotAdded = (entry: SecretEntry | null) => !!entry?.value && 'Press Add for the secret or close its row, then send'

function useReplySecrets(mail: MailItem | null): ReplySecrets {
  const { secrets: held, entry } = useStore((s) => (mail ? s.replyDrafts[mail.id] : undefined) ?? EMPTY_REPLY)
  return useMemo(() => {
    const patch: (next: (prev: ReplyDraft) => Partial<ReplyDraft>) => void = (next) => mail && patchReply(mail, next)
    const change = (next: SecretEntry | null) => patch(() => ({ entry: next }))
    return {
      held,
      remove: (name) => patch(({ secrets }) => ({ secrets: secrets.filter((s) => s.name !== name) })),
      entering: {
        entry,
        open: () => change(entry ?? EMPTY_ENTRY),
        change,
        add: () => {
          if (!entry || !secretReady(entry)) return
          const name = shownName(entry)
          patch(({ secrets }) => ({ entry: null, secrets: [...secrets.filter((s) => s.name !== name), { name, file: crypto.randomUUID().replaceAll('-', ''), value: entry.value }] }))
        },
      },
    }
  }, [mail, held, entry])
}

export function useReply(mail: MailItem) {
  const { sessionId } = mail.sender
  const draft = useStore((s) => s.replyDrafts[mail.id] ?? EMPTY_REPLY)
  const setText = useCallback((next: string | ((prev: string) => string)) => patchReply(mail, ({ text }) => ({ text: typeof next === 'function' ? next(text) : next })), [mail])
  const changeFiles = useCallback((next: (prev: ChatAttachment[]) => ChatAttachment[]) => patchReply(mail, ({ attachments }) => ({ attachments: next(attachments) })), [mail])
  const files = useFileAttach(sessionId ?? '', `mail:${mail.id}`, draft.attachments, changeFiles)
  const secrets = useReplySecrets(mail)
  const [sending, setSending] = useState(false)
  const answered = draft.waited && mail.answered
  const onSend = (text: string) => {
    if (heldBack(secretNotAdded(draft.entry))) return
    const sent = { ...draft, text }
    setSending(true)
    patchReply(mail, () => EMPTY_REPLY)
    void giveReply(mail, sent).then((ok) => {
      setSending(false)
      patchReply(mail, (since) => (ok ? { waited: false } : withUnsentReply(since, sent)))
    })
  }
  const box = { text: draft.text, setText, onSend, sending, ...(sessionId === null ? {} : { files, secrets }) }
  return { box, answered, release: () => patchReply(mail, () => ({ waited: false })) }
}

export function useReplying(sessionId: string, inputRef: RefObject<HTMLTextAreaElement | null>, wordless: boolean) {
  const mail = useStore((s) => s.replyingTo[sessionId] ?? null)
  const answered = useStore((s) => !!mail?.needsReply && Object.values(s.mailPeeks).some((p) => p.state === 'read' && p.mail.id === mail.id && p.mail.answered))
  const secrets = useReplySecrets(mail)
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  const sending = mail !== null && sendingTo === mail.id
  const empty = wordless && secrets.held.length === 0
  const idle = answered && !sending && empty && !secrets.entering.entry
  useEffect(() => {
    if (idle && document.activeElement !== inputRef.current) useStore.getState().endReply(sessionId)
  }, [idle, sessionId, inputRef])

  const close = () => {
    useStore.getState().endReply(sessionId)
    inputRef.current?.focus({ preventScroll: true })
  }
  const send = (to: MailItem, text: string, attachments: ChatAttachment[]): boolean => {
    const { held, entering } = secrets
    if (heldBack(answered ? 'This mail is already answered. Close the reply, then send' : secretNotAdded(entering.entry))) return false
    setSendingTo(to.id)
    inputRef.current?.focus({ preventScroll: true })
    useStore.getState().setDraft(sessionId, EMPTY_DRAFT)
    patchReply(to, () => ({ secrets: [], entry: null }))
    void giveReply(to, { text, attachments, secrets: held }).then((ok) => {
      setSendingTo(null)
      const { sessions, drafts, uploading, replyingTo, replyDrafts, toast, setDraft, setToast, replyTo, endReply } = useStore.getState()
      const here = replyingTo[sessionId]?.id === to.id
      const free = here || (!replyingTo[sessionId] && !drafts[sessionId] && !uploading[sessionId])
      if (!ok && sessions[sessionId] && free) {
        setDraft(sessionId, withUnsent(drafts[sessionId] ?? EMPTY_DRAFT, text, attachments))
        patchReply(to, (since) => ({ secrets: withUnsentSecrets(since.secrets, held) }))
        if (!here) replyTo(sessionId, to)
      } else if (!ok) {
        patchReply(to, (since) => ({ ...withUnsentReply(since, { text, attachments, secrets: [...held] }), unsent: true }))
        setToast(`${(toast ?? 'Your reply was not sent').replace(/\.$/, '')}. Reply to that mail again for its words`)
      } else if (here) {
        const since = replyDrafts[to.id]
        if (drafts[sessionId] || uploading[sessionId] || since?.secrets.length || since?.entry) replyTo(sessionId, { ...to, needsReply: false })
        else endReply(sessionId)
      }
    })
    return true
  }
  return { mail, answered, secrets, sending, empty, close, send }
}
