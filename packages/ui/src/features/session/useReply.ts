import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { withMailFiles, type MailItem } from '@cc/protocol/client'
import { replyOf, replyPlace, withUnsentReply } from '../../store/patch.js'
import { EMPTY_REPLY, useStore, type ChatAttachment, type Draft, type ReplyDraft, type SecretEntry } from '../../store/store.js'
import type { DraftSecrets } from './attachments.jsx'
import { useFileAttach } from './FileAttach.jsx'
import type { ReplySecrets } from './useSecretRow.jsx'
import { EMPTY_ENTRY, secretReady, shownName } from './secretEntry.js'

export const emptyDraft = (mailId: string, s = useStore.getState()): boolean =>
  !s.replyDrafts[mailId] && !s.uploading[`mail:${mailId}`]

export function patchReply(mail: MailItem, sessionId: string | undefined, next: (prev: ReplyDraft) => Partial<ReplyDraft>): void {
  const s = useStore.getState()
  const place = replyPlace(s, mail.id, sessionId)
  const prev = s.replyDrafts[place] ?? { ...EMPTY_REPLY, waited: mail.needsReply }
  s.setReplyDraft(place, { ...prev, ...next(prev) })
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

function useReplySecrets(mail: MailItem | null, sessionId?: string): ReplySecrets {
  const { secrets: held, entry } = useStore((s) => replyOf(s, mail, sessionId))
  return useMemo(() => {
    const patch: (next: (prev: ReplyDraft) => Partial<ReplyDraft>) => void = (next) => mail && patchReply(mail, sessionId, next)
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
  }, [mail, sessionId, held, entry])
}

function useSendReply(mail: MailItem | null, sessionId?: string, settled: (ok: boolean, mail: MailItem) => void = () => {}) {
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  const send = (sent: ReplyDraft): void => {
    if (!mail || heldBack(secretNotAdded(sent.entry))) return
    setSendingTo(mail.id)
    patchReply(mail, sessionId, () => EMPTY_REPLY)
    void giveReply(mail, sent).then((ok) => {
      setSendingTo(null)
      patchReply(mail, sessionId, (since) => (ok ? { waited: false } : withUnsentReply(since, sent)))
      settled(ok, mail)
    })
  }
  return { send, sending: mail !== null && sendingTo === mail.id }
}

export function useReply(mail: MailItem) {
  const { sessionId } = mail.sender
  const draft = useStore((s) => replyOf(s, mail))
  const setText = useCallback((next: string | ((prev: string) => string)) => patchReply(mail, undefined, ({ text }) => ({ text: typeof next === 'function' ? next(text) : next })), [mail])
  const changeFiles = useCallback((next: (prev: ChatAttachment[]) => ChatAttachment[]) => patchReply(mail, undefined, ({ attachments }) => ({ attachments: next(attachments) })), [mail])
  const files = useFileAttach(sessionId ?? '', `mail:${mail.id}`, draft.attachments, changeFiles)
  const secrets = useReplySecrets(mail)
  const { send, sending } = useSendReply(mail)
  const answered = draft.waited && mail.answered
  const box = { text: draft.text, setText, onSend: (text: string) => send({ ...draft, text }), sending, ...(sessionId === null ? {} : { files, secrets }) }
  return { box, answered, release: () => patchReply(mail, undefined, () => ({ waited: false })) }
}

export function useReplying(sessionId: string, mail: MailItem | null, inputRef: RefObject<HTMLTextAreaElement | null>, wordless: boolean) {
  const answered = useStore((s) => !!mail?.needsReply && Object.values(s.mailPeeks).some((p) => p.state === 'read' && p.mail.id === mail.id && p.mail.answered))
  const secrets = useReplySecrets(mail, sessionId)
  const { send: give, sending } = useSendReply(mail, sessionId, (ok, to) => {
    const s = useStore.getState()
    const here = s.replyingTo[sessionId]?.id === to.id
    if (!ok && !here) s.setToast(`${(s.toast ?? 'Your reply was not sent').replace(/\.$/, '')}. Reply to that mail again for its words`)
    if (!ok || !here) return
    if (s.replyDrafts[replyPlace(s, to.id, sessionId)] || s.uploading[sessionId]) s.replyTo(sessionId, { ...to, needsReply: false })
    else s.endReply(sessionId)
  })
  const empty = wordless && secrets.held.length === 0
  const idle = answered && !sending && empty && !secrets.entering.entry
  useEffect(() => {
    if (idle && document.activeElement !== inputRef.current) useStore.getState().endReply(sessionId)
  }, [idle, sessionId, inputRef])

  const close = () => {
    useStore.getState().endReply(sessionId)
    inputRef.current?.focus({ preventScroll: true })
  }
  const send = (sent: ReplyDraft): void => {
    if (heldBack(answered && 'This mail is already answered. Close the reply, then send')) return
    inputRef.current?.focus({ preventScroll: true })
    give(sent)
  }
  return { answered, secrets, sending, empty, close, send }
}
