import { plainLine, type MailItem, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { useStore } from '../../store/store.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { PartyName } from './PartyName.js'
import { mailStateLabel } from './mailLabels.js'

/**
 * A mail as a row of the inbox's "Everything" (design §8, docs/plans/mailbox.md §12.3 B), drawn by `Inbox`: who to whom, its first line, its marks
 * and its age. Unread is the dot and the brighter words. Nothing here takes the list's keys, so Move, Open and Done still mean what they meant for
 * the sessions.
 */
export function MailRow({ mail: m }: { mail: MailItem }) {
  const open = useStore((s) => s.openMail)
  return (
    <li className="rounded-field transition-colors hover:bg-surface-hover/25">
      <button className="flex w-full min-w-0 items-center gap-2.5 py-2 pl-3 pr-3 text-left" onClick={() => void open(m.id)} data-testid={`mail-row-${m.id}`}>
        <span className={`w-2 shrink-0 text-center text-2xs ${m.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={m.unread ? 'Unread' : undefined}>
          ●
        </span>
        <People owner={m.sender} assignee={m.to} testId={`mail-people-${m.id}`} />
        {/* The first line takes the width left over, so on a crowded row it is cut before the names (#2258). `ink` while it asks to be read, else `ink-muted` (themes.md, the urgency order) */}
        <span className={`min-w-0 truncate text-md ${m.unread ? 'text-ink' : 'text-ink-muted'}`} data-testid={`mail-subject-${m.id}`}>
          {plainLine(m.body, 140)}
        </span>
        <span className="ml-auto shrink-0 text-xs text-ink-faint" data-testid={`mail-state-${m.id}`}>
          {mailStateLabel(m)}
        </span>
        <span className="readout w-12 shrink-0 text-right text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </button>
    </li>
  )
}

/**
 * Who the work is between, from the person's side: the one who gave it, and the one who has it with its live dot (#2258 option A: the assignee's state,
 * not the giver's). The person, as the giver, goes unsaid
 */
function People({ owner, assignee, testId }: { owner: MailParty; assignee: MailParty | null; testId?: string }) {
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
