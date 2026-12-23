import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { MailItem } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { Fold } from '../../components/Fold.js'
import { useStore } from '../../store/store.js'
import { replyMode } from '../inbox/replyMode.js'
import { ReplyBox } from './ReplyBox.js'

const drafted = (mailId: string): boolean => mailId in useStore.getState().replyDrafts

const holdsFocus = (el: HTMLElement | null): boolean => !!el?.contains(document.activeElement)

export function MailReply({ mail: m, waits }: { mail: MailItem; waits: boolean }) {
  const answer = useStore((s) => s.answerMail)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const answered = useRef(false)
  const [asked, setAsked] = useState(() => !waits && drafted(m.id))
  const mode = useMemo(
    () =>
      replyMode(m, async (...reply) => {
        answered.current = true
        const sent = await answer(...reply)
        answered.current = sent
        if (sent) {
          if (holdsFocus(box.current)) button.current?.focus({ preventScroll: true })
          setAsked(false)
        }
        return sent
      }),
    [m, answer],
  )
  useLayoutEffect(() => {
    if (waits || !holdsFocus(box.current)) return
    if (drafted(m.id) && !answered.current) setAsked(true)
    else button.current?.focus({ preventScroll: true })
  }, [waits, m.id])
  const toggle = () => {
    flushSync(() => setAsked(!asked))
    box.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }
  return (
    <div className="w-full">
      <Fold open={!waits} className="pb-1">
        <Button ref={button} variant="ghost" size="xs" aria-pressed={asked} onClick={toggle} data-testid="mail-line-reply">
          Reply
        </Button>
      </Fold>
      <div ref={box}>
        <Fold open={waits || asked} testId="mail-line-box">
          <ReplyBox mode={mode} framed={false} />
        </Fold>
      </div>
    </div>
  )
}
