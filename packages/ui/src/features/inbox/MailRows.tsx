import { chainRoot, plainLine, type MailItem, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { ListRow } from '../../components/ListRow.jsx'
import { PartyName } from './PartyName.js'
import { mailStateLabel } from './mailLabels.js'
import type { ChainRow } from './inboxList.js'

/**
 * A mail as a row of the inbox's "All mail" (design §8, docs/plans/mailbox.md §12.3 B), drawn by `Inbox`: who to whom, its first line, its marks
 * and its age. Unread is the dot and the brighter words. Nothing here takes the list's keys, so Move, Open and Done still mean what they meant for
 * the sessions.
 */
export function MailRow({ chain }: { chain: ChainRow }) {
  const open = useStore((s) => s.openMail)
  const m = { ...chain.latest, unread: chain.unread }
  // Named by its chain, as it stays one row while the chain grows; it opens on the mail waiting on the person, else the latest
  const id = chainRoot(m)
  return (
    <ListRow onClick={() => void open((chain.waits ?? m).id)} testId={`mail-row-${id}`}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className={`w-2 shrink-0 text-center text-2xs ${m.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={m.unread ? 'Unread' : undefined}>
          ●
        </span>
        <People owner={m.sender} assignee={m.to} testId={`mail-people-${id}`} />
        {/* The first line takes the width left over, so on a crowded row it is cut before the names (#2258). `ink` while it asks to be read, else `ink-muted` (themes.md, the urgency order) */}
        <span className={`min-w-0 truncate text-md ${m.unread ? 'text-ink' : 'text-ink-muted'}`} data-testid={`mail-subject-${id}`}>
          {plainLine(m.body, 140)}
        </span>
        {chain.size > 1 && (
          <span className="readout shrink-0 text-xs text-ink-faint" data-testid={`mail-chain-size-${id}`}>
            · {chain.size}
          </span>
        )}
        <span className="ml-auto shrink-0 text-xs text-ink-faint" data-testid={`mail-state-${id}`}>
          {mailStateLabel(chain.waits ?? m)}
        </span>
        <span className="readout w-12 shrink-0 text-right text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </span>
    </ListRow>
  )
}

/**
 * A mail waiting on the person's reply, as a row of the inbox's Waiting (design §8), drawn by `Inbox`: who sent it and their project, as a
 * session row names it, its age, and its first line; every such mail waits on the person, so it says no state. Its words, choices and
 * Done are in the pane beside the list (`MailView`).
 */
export function WaitingMailRow({ mail: m, active, leaving, onClick }: { mail: MailItem; active: boolean; leaving: boolean; onClick: () => void }) {
  const project = useStore((s) => {
    const own = m.sender.sessionId === null ? undefined : s.sessions[m.sender.sessionId]
    return own ? projectLabelOf(s.projects, own.projectId) : ''
  })
  return (
    <ListRow active={active} leaving={leaving} onClick={onClick} testId={`mail-waiting-${m.id}`}>
      <span className="flex min-w-0 items-center gap-2.5">
        <PartyName party={m.sender} className={`text-md ${m.unread ? 'text-ink' : 'text-ink-muted'}`} />
        {project && <span className="truncate text-xs text-ink-faint">{project}</span>}
        <span className="readout ml-auto shrink-0 text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </span>
      <span className="block truncate pt-0.5 text-md text-ink-muted" data-testid={`mail-waiting-text-${m.id}`}>
        {plainLine(m.body, 140)}
      </span>
    </ListRow>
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
