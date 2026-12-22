import { chainRoot, plainLine, type MailParty } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { ListRow } from '../../components/ListRow.jsx'
import { PartyName } from './PartyName.js'
import { mailStateLabel } from './mailLabels.js'
import { Button } from '../../components/Button.js'
import { RowApproval } from '../approval/RowApproval.jsx'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import type { ChainRow, InboxRow } from './inboxList.js'
import { RowActions } from './RowActions.jsx'

const WAITING_TEXT_MAX = 300

type WaitingRowProps = { row: InboxRow; active: boolean; leaving: boolean; settled: boolean; onShow: () => void; onOpen: () => void }

export function MailRow({ chain }: { chain: ChainRow }) {
  const open = useStore((s) => s.openMail)
  const m = { ...chain.latest, unread: chain.unread }
  const id = chainRoot(m)
  return (
    <ListRow onClick={() => void open(chain.waits ?? chain.latest)} testId={`mail-row-${id}`}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className={`w-2 shrink-0 text-center text-2xs ${m.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={m.unread ? 'Unread' : undefined}>
          ●
        </span>
        <People owner={m.sender} assignee={m.to} testId={`mail-people-${id}`} />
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

export function WaitingMailRow({ row: { mail: m, about }, active, leaving, settled, onShow, onOpen }: WaitingRowProps) {
  const project = useStore((s) => {
    const from = about ?? (m.sender.sessionId === null ? undefined : s.sessions[m.sender.sessionId])
    return from ? projectLabelOf(s.projects, from.projectId) : ''
  })
  const buttons = !about ? null : about.pendingApproval ? (
    <RowApproval sessionId={about.id} keys={active} settled={settled} onOpen={onShow} />
  ) : about.pendingQuestions?.length ? (
    <Button shape="pill" variant="quiet" className="mb-2 ml-3" onClick={onShow} aria-label={`Answer: ${about.name}`} data-testid={`inbox-answer-${about.id}`}>
      Answer
    </Button>
  ) : (
    <RowActions it={about} at="inbox" onOpen={onOpen} className="pb-2 pl-3 pr-3" />
  )
  return (
    <ListRow active={active} leaving={leaving} onClick={onShow} testId={`mail-waiting-${m.id}`} below={buttons}>
      <span className="flex min-w-0 items-center gap-2.5">
        <PartyName party={m.sender} className={`text-md ${m.unread ? 'text-ink' : 'text-ink-muted'}`} />
        {project && <span className="truncate text-xs text-ink-faint">{project}</span>}
        {about && <SessionMachineTag sessionId={about.id} testId={`mail-waiting-machine-${m.id}`} />}
        <span className="readout ml-auto shrink-0 text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </span>
      <span className="line-clamp-2 pt-0.5 text-md text-ink-muted" data-testid={`mail-waiting-text-${m.id}`}>
        {about ? m.body : plainLine(m.body, WAITING_TEXT_MAX)}
      </span>
    </ListRow>
  )
}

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
