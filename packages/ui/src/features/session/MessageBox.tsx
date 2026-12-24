import { memo, useCallback, useEffect, useLayoutEffect, useRef, type Ref } from 'react'
import { useStore } from '../../store/store.js'
import { Composer } from './Composer.jsx'
import { ReplyComposer } from './ReplyComposer.jsx'
import { ReplyStrip } from './ReplyStrip.jsx'
import type { ButtonShown } from './SendOrStop.jsx'
import type { ComposerDrop } from './useComposerDrop.jsx'

export const MessageBox = memo(function MessageBox({
  sessionId,
  framed,
  onMenuOpenChange,
  dropRef,
}: {
  sessionId: string
  framed: boolean
  onMenuOpenChange: (open: boolean) => void
  dropRef: Ref<ComposerDrop>
}) {
  const mail = useStore((s) => s.replyingTo[sessionId] ?? null)
  const answered = useStore((s) => {
    const peek = mail?.needsReply ? s.mailPeeks[mail.id] : undefined
    return peek?.state === 'read' && peek.mail.answered
  })
  const box = useRef<HTMLDivElement>(null)
  const caretGoesOn = useRef(false)
  const shown: ButtonShown = useRef(null)
  const last = useRef({ sessionId, mail })
  const before = last.current.sessionId === sessionId ? last.current.mail : mail
  useEffect(() => {
    last.current = { sessionId, mail }
  }, [sessionId, mail])
  const close = useCallback(() => {
    const shown = last.current.sessionId === sessionId
    caretGoesOn.current = shown && !!box.current?.contains(document.activeElement)
    useStore.getState().endReply(sessionId)
  }, [sessionId])
  const closeByHand = useCallback(() => {
    close()
    caretGoesOn.current = true
  }, [close])
  useLayoutEffect(() => {
    if (caretGoesOn.current) box.current?.querySelector('textarea')?.focus({ preventScroll: true })
    caretGoesOn.current = false
  }, [mail])
  const strip = <ReplyStrip mail={mail} before={before} answered={answered} onClose={closeByHand} />
  const shared = { sessionId, framed, strip, onMenuOpenChange, dropRef, shown }
  return (
    <div ref={box}>
      {mail ? <ReplyComposer key={mail.id} {...shared} mail={mail} answered={answered} close={close} closeByHand={closeByHand} /> : <Composer {...shared} />}
    </div>
  )
})
