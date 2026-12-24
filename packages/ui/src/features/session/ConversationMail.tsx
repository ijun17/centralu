import { useState } from 'react'
import { closingAttachmentPaths, type MailItem, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { messageBubble } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import type { OtherChoice } from '../../components/ChoiceList.js'
import { Fold } from '../../components/Fold.js'
import { MailIcon } from '../../components/icons.js'
import { MarkLine } from '../../components/MarkLine.js'
import { Pill } from '../../components/Pill.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { mailPane } from '../inbox/inboxList.js'
import { MailChoices, pickedIn } from '../inbox/MailChoices.js'
import { firstSentence } from './firstSentence.js'
import { MailFiles } from './MailFiles.js'
import { Markdown } from './Markdown.js'

const KIND: Record<NonNullable<MailItem['kind']>, string> = { ask: 'Ask', answer: 'Answer', note: 'Note' }

export function ConversationMail({ mail: m, sessionId, sent, arriving }: { mail: MailItem; sessionId: string; sent: boolean; arriving: boolean }) {
  const withPerson = m.sender.kind === 'person' || m.to.kind === 'person'
  return (
    <div className={arriving ? 'cc-fade' : ''} data-testid="mail-line-message" data-mail={m.id} data-mail-whole={withPerson || undefined} data-sent={sent || undefined}>
      {withPerson ? (
        <WholeMail mail={m} sessionId={sessionId} sent={sent} />
      ) : (
        <MarkLine icon={<MailIcon />} data-mark="mail" folded={<div className="pb-3 pt-1.5"><WholeMail mail={m} sessionId={sessionId} sent={sent} /></div>}>
          <Summary mail={m} sent={sent} />
        </MarkLine>
      )}
    </div>
  )
}

function Summary({ mail: m, sent }: { mail: MailItem; sent: boolean }) {
  const name = partyName(sent ? m.to : m.sender)
  const words = firstSentence(m.body)
  return (
    <span className="flex min-w-0 items-center gap-1" data-testid="mail-line-summary">
      <span className="shrink-0 text-ink-muted">{sent ? 'To' : 'From'}</span>{' '}
      <span className="max-w-36 shrink-0 truncate text-ink-muted" title={name}>{name}</span>{' '}
      {m.kind && <span className="shrink-0">· {KIND[m.kind]}</span>}{' '}
      {words && <span className="min-w-0 truncate" title={words}>· {words}</span>}
    </span>
  )
}

function WholeMail({ mail: m, sessionId, sent }: { mail: MailItem; sessionId: string; sent: boolean }) {
  const byPerson = m.sender.kind === 'person' ? closingAttachmentPaths(m) : null
  const toPerson = m.to.kind === 'person'
  const waits = useStore((s) => toPerson && !!s.mail?.waiting.some((w) => w.id === m.id))
  const [waited, setWaited] = useState(waits)
  if (waits && !waited) setWaited(true)
  const answerable = useStore((s) => waited || !m.needsReply || !!s.mail?.feed.some((f) => f.id === m.id))
  const replies = mailPane(m).reply && answerable
  const reply = () => useStore.getState().replyTo(sessionId, m)
  return (
    <div className={`flex min-w-0 flex-col gap-2 ${sent ? 'items-start' : 'items-end'}`}>
      <div className={`min-w-0 ${toPerson ? 'w-full' : 'max-w-[75%]'} text-md ${messageBubble(byPerson ? 'mine' : 'theirs')}`} data-mail-by={byPerson ? 'person' : 'other'}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 pb-1 text-xs text-ink-muted" data-testid="mail-line-head">
          <span className="flex min-w-0 items-center gap-1.5">
            <MailIcon />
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
      {m.choices && <Choices mail={m} open={waits} other={replies && waited ? { label: 'Something else', onPick: reply } : undefined} className={toPerson ? 'w-full' : 'w-[75%]'} />}
      {replies && (
        <Fold open={!waits || !m.choices} className="pb-1">
          <Button variant="ghost" size="xs" onClick={reply} data-testid="mail-line-reply">
            Reply
          </Button>
        </Fold>
      )}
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

function Choices({ mail: m, open, other, className }: { mail: MailItem; open: boolean; other: OtherChoice | undefined; className: string }) {
  const picked = useStore((s) => (open ? null : pickedIn(Object.values(s.mailPeeks).flatMap((p) => (p.state === 'read' ? [p.mail] : [])), m.id)))
  return <MailChoices mail={m} open={open} pickedBefore={picked} other={other} className={className} />
}
