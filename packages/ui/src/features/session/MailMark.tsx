import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { MailDelivered } from '@cc/protocol/client'
import { MailIcon } from '../../components/icons.jsx'
import { MarkLine } from '../../components/MarkLine.jsx'
import { useStore } from '../../store/store.js'
import { ConversationMail } from './ConversationMail.jsx'
import { useKeptOpen, type RowPlace } from './chat-rows/keptOpen.js'

export function MailMark({ text, delivered = [], sent = false, place, arriving }: { text: string; delivered?: MailDelivered[]; sent?: boolean; place: RowPlace; arriving: boolean }) {
  const { sessionId } = place
  const [open, keep] = useKeptOpen(place, 'mark')
  const peekMail = useStore((s) => s.peekMail)
  const peeks = useStore(useShallow((s) => delivered.map((d) => s.mailPeeks[d.messageId])))
  const mails = peeks.flatMap((p) => (p?.state === 'read' ? [p.mail] : []))
  const [fades] = useState(arriving)
  const failed = peeks.find((p) => p?.state === 'failed')
  const gone = peeks.filter((p) => p?.state === 'gone').length
  const goneWords = gone === 1 ? '1 message is no longer kept' : `${gone} messages are no longer kept`
  const unread = delivered.length - mails.length - gone
  return (
    <div className="flex flex-col gap-3 has-[[data-mail]]:gap-6">
      {mails.map((m) => (
        <ConversationMail key={m.id} mail={m} sessionId={sessionId} sent={sent || (m.sender.sessionId === sessionId && m.to.sessionId !== sessionId)} arriving={fades} />
      ))}
      {(unread > 0 || delivered.length === 0) && (
        <MarkLine
          kind="mail"
          text={text}
          icon={<MailIcon />}
          folded={failed && <Failed reason={failed.reason} />}
          open={open}
          onToggle={() => {
            if (!open) void peekMail(delivered.map((d) => d.messageId), true)
            keep(!open)
          }}
        >
          <Words text={text} />
        </MarkLine>
      )}
      {gone > 0 && (
        <MarkLine kind="mail" text={goneWords} icon={<MailIcon />}>
          <span data-testid="mail-line-gone">{goneWords}</span>
        </MarkLine>
      )}
    </div>
  )
}

const Words = ({ text }: { text: string }) => (
  <span className="block truncate" title={text} data-testid="notice-summary">
    {text}
  </span>
)

const Failed = ({ reason }: { reason: string }) => (
  <p className="pt-1.5 text-center text-2xs text-ink-faint" data-testid="mail-line-failed">
    Could not read this mail: {reason}
  </p>
)
