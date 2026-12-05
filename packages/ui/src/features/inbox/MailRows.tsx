import type { ReactNode } from 'react'
import { plainLine, type MailItem, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { useStore } from '../../store/store.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { PartyName } from './PartyName.js'
import { mailStateLabel } from './mailLabels.js'

/**
 * The mailbox's rows of the inbox (design §8, docs/plans/mailbox.md §12.3 B), drawn by `Inbox`: a mail as a row of "Everything", and the parts a
 * row of Tasks shares with it. Nothing here takes the list's keys, so Move, Open and Done still mean what they meant for the sessions.
 */

/** One mail in "Everything": who to whom, its first line, its marks and its age. Unread is the dot and the brighter words */
export function MailRow({ mail: m }: { mail: MailItem }) {
  const open = useStore((s) => s.openMail)
  return (
    <ListRow onClick={() => void open(m.id)} testId={`mail-row-${m.id}`}>
      <span className={`w-2 shrink-0 text-center text-2xs ${m.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={m.unread ? 'Unread' : undefined}>
        ●
      </span>
      <People owner={m.sender} assignee={m.to} testId={`mail-people-${m.id}`} />
      {/* The first line takes the width left over, so on a crowded row it is cut before the names (#2258) */}
      <RowSubject loud={m.unread} testId={`mail-subject-${m.id}`}>
        {plainLine(m.body, 140)}
      </RowSubject>
      <RowEnd state={mailStateLabel(m)} at={m.createdAt} testId={`mail-state-${m.id}`} />
    </ListRow>
  )
}

/** A row of the Inbox's lists, a mail in Everything or a task on Tasks (#1577): one look for both, the row the keys are on filled */
export function ListRow({ active, dim, onClick, testId, children }: { active?: boolean | undefined; dim?: boolean | undefined; onClick: () => void; testId: string; children: ReactNode }) {
  return (
    <li data-cursor={active || undefined} className={`rounded-field transition-colors ${active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'} ${dim ? 'opacity-80' : ''}`}>
      <button className="flex w-full min-w-0 items-center gap-2.5 py-2 pl-3 pr-3 text-left" onClick={onClick} data-testid={testId}>
        {children}
      </button>
    </li>
  )
}

/** A row's subject: `ink` while it asks to be read, else `ink-muted` (themes.md, the urgency order) */
export function RowSubject({ loud, testId, children }: { loud: boolean; testId?: string; children: ReactNode }) {
  return (
    <span className={`min-w-0 truncate text-md ${loud ? 'text-ink' : 'text-ink-muted'}`} data-testid={testId}>
      {children}
    </span>
  )
}

/** A row's end: its state word, then how long ago it last moved */
export function RowEnd({ state, at, testId }: { state: string; at: number; testId: string }) {
  return (
    <>
      <span className="ml-auto shrink-0 text-xs text-ink-faint" data-testid={testId}>
        {state}
      </span>
      <span className="readout w-12 shrink-0 text-right text-xs text-ink-faint">
        <RelativeAge when={at} />
      </span>
    </>
  )
}

/**
 * Who the work is between, from the person's side: the one who gave it, and the one who has it with its live dot (#2258 option A: the assignee's state,
 * not the giver's). The person, as the giver, goes unsaid
 */
export function People({ owner, assignee, testId }: { owner: MailParty; assignee: MailParty | null; testId?: string }) {
  const from = owner.kind === 'person' ? null : owner
  if (!from && !assignee) return null
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-ink-faint" data-testid={testId}>
      {from && <span className="shrink-0">{partyName(from)}</span>}
      {assignee && (
        <>
          <span aria-hidden>→</span>
          <PartyName party={assignee} />
        </>
      )}
    </span>
  )
}
