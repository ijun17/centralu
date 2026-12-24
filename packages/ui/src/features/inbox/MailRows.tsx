import { chainRoot, closingAttachmentPaths, plainLine } from '@cc/protocol/client'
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
const MAIL_ROW_MAX = 140
const NO_WORDS = 'Attachment'

type WaitingRowProps = { row: InboxRow; active: boolean; leaving: boolean; settled: boolean; onShow: () => void; onOpen: () => void }

export function MailRow({ chain }: { chain: ChainRow }) {
  const open = useStore((s) => s.openMail)
  const m = chain.latest
  const id = chainRoot(m)
  const byPerson = m.sender.kind === 'person'
  const latest = plainLine(byPerson ? closingAttachmentPaths(m).text : m.body, MAIL_ROW_MAX)
  const saysLatest = m.chainFirst !== undefined && chain.size > 1
  return (
    <ListRow compact onClick={() => void open(chain.waits ?? m)} testId={`mail-row-${id}`}>
      <span className="flex min-w-0 gap-1">
        <span className={`w-3 shrink-0 text-center text-2xs/5 ${chain.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={chain.unread ? 'Unread' : undefined}>
          ●
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2.5">
            <span className={`min-w-0 truncate text-md ${chain.unread ? 'font-medium text-ink' : 'text-ink-muted'}`} data-testid={`mail-subject-${id}`}>
              {(m.chainFirst ?? latest) || NO_WORDS}
            </span>
            <span className="readout ml-auto shrink-0 text-xs text-ink-faint">
              <RelativeAge when={m.createdAt} />
            </span>
          </span>
          <span className="flex items-baseline gap-2 text-xs text-ink-faint">
            <PartyName party={byPerson ? m.to : m.sender} className={saysLatest ? 'max-w-1/2 shrink-0' : ''} testId={`mail-people-${id}`} />
            {saysLatest && (
              <span className="min-w-0 truncate" data-testid={`mail-latest-${id}`}>
                {byPerson && 'You: '}
                {latest || NO_WORDS}
              </span>
            )}
            <span className="ml-auto shrink-0 text-ink-muted" data-testid={`mail-state-${id}`}>
              {mailStateLabel(chain.waits ?? m)}
            </span>
          </span>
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
    <Button shape="pill" className="mb-2 ml-3" onClick={onShow} aria-label={`Answer: ${about.name}`} data-testid={`inbox-answer-${about.id}`}>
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
