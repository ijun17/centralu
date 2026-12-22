import { useState } from 'react'
import { errorMessage, type MailDelivered } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { FromArrowIcon, MailIcon } from '../../components/icons.jsx'
import { MarkLine } from '../../components/MarkLine.jsx'
import { Button } from '../../components/Button.jsx'
import { messageBubble } from '../../components/bubble.js'
import { useStore } from '../../store/store.js'
import type { DeliveredMail } from '../../store/state/mail.js'

export function MailMark({ text, delivered }: { text: string; delivered?: MailDelivered[] }) {
  const [read, setRead] = useState<Read | null>(null)
  const readDeliveredMail = useStore((s) => s.readDeliveredMail)
  const icon = <MailIcon size={12} />
  const words = (
    <span className="block truncate" title={text} data-testid="notice-summary">
      {text}
    </span>
  )
  if (!delivered?.length) {
    return (
      <MarkLine icon={icon} data-mark="mail">
        {words}
      </MarkLine>
    )
  }
  const onOpen = () => {
    if (read && read.state !== 'failed') return
    setRead({ state: 'reading' })
    readDeliveredMail(delivered).then(
      (mail) => setRead({ state: 'read', mail }),
      (e: unknown) => setRead({ state: 'failed', reason: errorMessage(e) }),
    )
  }
  return (
    <MarkLine icon={icon} data-mark="mail" folded={<Delivered read={read ?? { state: 'reading' }} />} onOpen={onOpen}>
      {words}
    </MarkLine>
  )
}

type Read = { state: 'reading' } | { state: 'read'; mail: DeliveredMail } | { state: 'failed'; reason: string }

function Delivered({ read }: { read: Read }) {
  if (read.state !== 'read') {
    return (
      <p className="pt-1.5 text-center text-2xs text-ink-faint" data-testid={`mail-line-${read.state}`}>
        {read.state === 'reading' ? 'Reading the mail…' : `Could not read this mail: ${read.reason}`}
      </p>
    )
  }
  const { messages, gone } = read.mail
  return (
    <div className="flex flex-col items-end gap-2 pt-2 pb-1">
      {messages.map((m) => (
        <div key={m.id} className="flex max-w-[75%] flex-col items-end" data-testid="mail-line-message">
          <div className="pb-0.5 text-xs text-ink-muted">
            {partyName(m.sender)} <FromArrowIcon />
          </div>
          <div className={`text-md ${messageBubble('theirs')}`}>
            <div className="line-clamp-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {m.body}
            </div>
          </div>
          <Button
            variant="ghost"
            size="xs"
            className="mt-0.5"
            data-testid="mail-line-inbox"
            onClick={() => {
              const store = useStore.getState()
              store.toggleInbox(true)
              void store.openMail(m)
            }}
          >
            Open in Inbox
          </Button>
        </div>
      ))}
      {gone > 0 && (
        <p className="self-center text-2xs text-ink-faint" data-testid="mail-line-gone">
          {gone === 1 ? '1 message is no longer kept' : `${gone} messages are no longer kept`}
        </p>
      )}
    </div>
  )
}
