import { useEffect, useMemo, useRef, type ReactNode, type Ref } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { replyMode } from '../inbox/replyMode.js'
import { ComposerFooter } from './ComposerFooter.jsx'
import { useComposerFocus } from './composerFocus.js'
import { TextComposer } from './TextComposer.jsx'
import { useComposerDrop, type ComposerDrop } from './useComposerDrop.jsx'
import type { ButtonShown } from './SendOrStop.jsx'
import { useReply } from './useReply.js'

const emptyDraft = (mailId: string): boolean => {
  const s = useStore.getState()
  return !s.replyDrafts[mailId] && !s.uploading[`mail:${mailId}`]
}

export function ReplyComposer({
  sessionId,
  mail,
  answered,
  framed,
  strip,
  onMenuOpenChange,
  dropRef,
  close,
  closeByHand,
  shown,
}: {
  sessionId: string
  mail: MailItem
  answered: boolean
  framed: boolean
  strip: ReactNode
  onMenuOpenChange: (open: boolean) => void
  dropRef: Ref<ComposerDrop>
  close: () => void
  closeByHand: () => void
  shown: ButtonShown
}) {
  const answer = useStore((s) => s.answerMail)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const mode = useMemo(
    () =>
      replyMode(mail, async (...words) => {
        const sent = await answer(...words)
        if (sent && useStore.getState().replyingTo[sessionId]?.id === mail.id && emptyDraft(mail.id)) close()
        return sent
      }),
    [mail, answer, sessionId, close],
  )
  const reply = useReply(mode)
  const { accept, notice } = useComposerDrop({ sessionId, inputRef, setText: reply.setText, takeFiles: reply.files?.take, dropRef })
  useComposerFocus(sessionId, inputRef)
  const { sending } = reply
  useEffect(() => {
    if (answered && !sending && emptyDraft(mail.id) && document.activeElement !== inputRef.current) close()
  }, [answered, sending, mail.id, close])
  return (
    <TextComposer
      {...reply}
      onSend={(words) => {
        inputRef.current?.focus()
        reply.onSend(words)
      }}
      inConversation={{
        sessionId,
        inputRef,
        framed,
        strip,
        notice,
        footer: <ComposerFooter sessionId={sessionId} onMenuOpenChange={onMenuOpenChange} />,
        onDrop: (dt) => void accept(dt),
        onEscape: closeByHand,
        shown,
      }}
    />
  )
}
