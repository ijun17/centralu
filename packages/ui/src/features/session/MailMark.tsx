import { useShallow } from 'zustand/react/shallow'
import type { MailDelivered } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { FromArrowIcon, MailIcon } from '../../components/icons.jsx'
import { MarkLine } from '../../components/MarkLine.jsx'
import { Button } from '../../components/Button.jsx'
import { messageBubble } from '../../components/bubble.js'
import { useStore } from '../../store/store.js'
import type { MailPeek } from '../../store/state/mail.js'

export function MailMark({ text, delivered }: { text: string; delivered?: MailDelivered[] }) {
  const peekMail = useStore((s) => s.peekMail)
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
  const ids = delivered.map((d) => d.messageId)
  return (
    <MarkLine icon={icon} data-mark="mail" folded={<Delivered ids={ids} />} onOpen={() => void peekMail(ids, true)}>
      {words}
    </MarkLine>
  )
}

function Delivered({ ids }: { ids: string[] }) {
  const peeks = useStore(useShallow((s) => ids.map((id) => s.mailPeeks[id])))
  const failed = peeks.find((p): p is Extract<MailPeek, { state: 'failed' }> => p?.state === 'failed')
  if (failed || peeks.some((p) => p === undefined || p.state === 'reading')) {
    return (
      <p className="pt-1.5 text-center text-2xs text-ink-faint" data-testid={`mail-line-${failed ? 'failed' : 'reading'}`}>
        {failed ? `Could not read this mail: ${failed.reason}` : 'Reading the mail…'}
      </p>
    )
  }
  const messages = peeks.flatMap((p) => (p?.state === 'read' ? [p.mail] : []))
  const gone = peeks.length - messages.length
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
