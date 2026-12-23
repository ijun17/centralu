import { closingAttachmentPaths, type MailItem, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { messageBubble } from '../../components/bubble.js'
import { MailIcon } from '../../components/icons.js'
import { Pill } from '../../components/Pill.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { MailChoices, pickedIn } from '../inbox/MailChoices.js'
import { MailFiles } from './MailFiles.js'
import { Markdown } from './Markdown.js'

const KIND: Record<NonNullable<MailItem['kind']>, string> = { ask: 'Ask', answer: 'Answer', note: 'Note' }

export function ConversationMail({ mail: m, sent, arriving }: { mail: MailItem; sent: boolean; arriving: boolean }) {
  const byPerson = m.sender.kind === 'person' ? closingAttachmentPaths(m) : null
  const width = m.to.kind === 'person' ? 'w-full' : 'max-w-[75%]'
  return (
    <div className={`flex min-w-0 flex-col ${sent ? 'items-start' : 'items-end'} ${arriving ? 'cc-fade' : ''}`} data-testid="mail-line-message" data-mail={m.id} data-sent={sent || undefined}>
      <div className={`min-w-0 ${width} text-md ${messageBubble(byPerson ? 'mine' : 'theirs')}`} data-mail-by={byPerson ? 'person' : 'other'}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 pb-1 text-xs text-ink-muted" data-testid="mail-line-head">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0"><MailIcon size={12} /></span>
            <span className="shrink-0">{sent ? 'To' : 'From'}</span>
            <Party party={sent ? m.to : m.sender} />
          </span>
          <span className="shrink-0 whitespace-nowrap text-ink-faint">
            {m.kind && `${KIND[m.kind]} · `}<RelativeAge when={m.createdAt} />
          </span>
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]" data-testid="mail-line-body">
          {byPerson ? <span className="whitespace-pre-wrap">{byPerson.text}</span> : <Markdown text={m.body} projectRoot={null} />}
        </div>
        {byPerson && <MailFiles files={byPerson.attachments} sessionId={m.to.sessionId} />}
      </div>
      {m.choices && <Choices mail={m} />}
    </div>
  )
}

function Party({ party }: { party: MailParty }) {
  const known = useStore((s) => party.sessionId !== null && !!s.sessions[party.sessionId])
  const name = partyName(party)
  const { sessionId } = party
  if (!known || sessionId === null) return <span className="min-w-0 truncate text-ink" title={name}>{name}</span>
  return (
    <Pill size="line" tone="muted" onClick={() => useStore.getState().focusSession(sessionId)} title={`Open ${name}`} data-testid="mail-line-session">
      <span className="truncate">{name}</span>
      <span aria-hidden>→</span>
    </Pill>
  )
}

function Choices({ mail: m }: { mail: MailItem }) {
  const open = useStore((s) => !!s.mail?.waiting.some((w) => w.id === m.id))
  const picked = useStore((s) => (open ? null : pickedIn(Object.values(s.mailPeeks).flatMap((p) => (p.state === 'read' ? [p.mail] : [])), m.id)))
  return <MailChoices mail={m} open={open} pickedBefore={picked} className="w-full" />
}
