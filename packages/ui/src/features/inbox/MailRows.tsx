import { partyName, sessionLook } from '@cc/core'
import { closingFiles, plainLine } from '@cc/protocol/client'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../../store/store.js'
import { projectLabelOf, sessionNameOf } from '../../store/names.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { ListRow, RowLines } from '../../components/ListRow.jsx'
import { PartyName, usePartyName } from '../session/PartyName.js'
import { mailStateLabel } from '../session/mailLabels.js'
import { emptyDraft } from '../session/useReply.js'
import { Button } from '../../components/Button.js'
import { RowApproval } from '../approval/RowApproval.jsx'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import type { ChainRow, InboxRow } from './inboxList.js'
import { RowActions } from './RowActions.jsx'

const WAITING_TEXT_MAX = 300
const MAIL_ROW_MAX = 140
const NO_WORDS = 'Attachment'

type WaitingRowProps = { row: InboxRow; active: boolean; leaving: boolean; onShow: () => void; onOpen: () => void }

export function MailRow({ chain }: { chain: ChainRow }) {
  const m = chain.latest
  const id = m.rootId
  const withWords = () => useStore.getState().mail?.feed.find((f) => f.rootId === id && !emptyDraft(f.id))
  const byPerson = m.sender.kind === 'person'
  const other = byPerson ? m.to : m.sender
  const otherName = usePartyName(other)
  const latest = plainLine(byPerson ? closingFiles(m).text : m.body, MAIL_ROW_MAX)
  const saysLatest = m.chainFirst !== undefined && chain.size > 1
  return (
    <ListRow
      as="mail-row"
      facts={{
        mail: (chain.waits ?? m).id,
        session: other.sessionId ?? undefined,
        from: byPerson ? partyName(m.sender) : otherName,
        to: byPerson ? otherName : partyName(m.to),
        text: latest,
        state: chain.waits ? 'waiting' : undefined,
        unread: chain.unread,
      }}
      compact
      onClick={() => void useStore.getState().openMail(chain.waits ?? withWords() ?? m)}
      testId={`mail-row-${id}`}
    >
      <span className="flex min-w-0 gap-1">
        <span className={`w-3 shrink-0 text-center text-2xs/5 ${chain.unread ? 'text-ink-signal' : 'text-transparent'}`} aria-label={chain.unread ? 'Unread' : undefined}>
          ●
        </span>
        <RowLines title={(m.chainFirst ?? latest) || NO_WORDS} titleTestId={`mail-subject-${id}`} strong={chain.unread} end={<RelativeAge when={m.createdAt} />}>
          <PartyName party={other} className={saysLatest ? 'max-w-1/2 shrink-0' : ''} testId={`mail-people-${id}`} />
          {saysLatest && (
            <span className="min-w-0 truncate" data-testid={`mail-latest-${id}`}>
              {byPerson && 'You: '}
              {latest || NO_WORDS}
            </span>
          )}
          <span className="ml-auto shrink-0 text-ink-muted" data-testid={`mail-state-${id}`}>
            {mailStateLabel(chain.waits ?? m)}
          </span>
        </RowLines>
      </span>
    </ListRow>
  )
}

export function WaitingMailRow({ row: { mail: m, about }, active, leaving, onShow, onOpen }: WaitingRowProps) {
  const [project, from] = useStore(
    useShallow((s) => {
      const session = about ?? (m.sender.sessionId === null ? undefined : s.sessions[m.sender.sessionId])
      return session ? [projectLabelOf(s.projects, session.projectId), sessionNameOf(s.machines, session)] : ['', partyName(m.sender)]
    }),
  )
  const words = about ? m.body : plainLine(m.body, WAITING_TEXT_MAX)
  const buttons = !about || about.proposal ? null : about.pendingApproval ? (
    <RowApproval sessionId={about.id} onOpen={onShow} />
  ) : about.pendingQuestions?.length ? (
    <Button shape="pill" className="mb-2 ml-3" onClick={onShow} aria-label={`Answer: ${about.name}`} data-testid={`inbox-answer-${about.id}`}>
      Answer
    </Button>
  ) : (
    <RowActions it={about} onOpen={onOpen} className="pb-2 pl-3 pr-3" />
  )
  return (
    <ListRow
      as="mail-row"
      facts={{
        mail: m.id,
        session: about?.id ?? m.sender.sessionId ?? undefined,
        project: project || undefined,
        from,
        to: partyName(m.to),
        text: words,
        state: about ? sessionLook(about) : 'waiting',
        unread: m.unread,
        selected: active,
      }}
      active={active}
      leaving={leaving}
      onClick={onShow}
      testId={`mail-waiting-${m.id}`}
      below={buttons}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <PartyName party={m.sender} className={`text-md ${m.unread ? 'text-ink' : 'text-ink-muted'}`} />
        {project && <span className="truncate text-xs text-ink-faint">{project}</span>}
        {about && <SessionMachineTag sessionId={about.id} testId={`mail-waiting-machine-${m.id}`} />}
        <span className="readout ml-auto shrink-0 text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </span>
      <span className="line-clamp-2 pt-0.5 text-md text-ink-muted" data-testid={`mail-waiting-text-${m.id}`}>
        {words}
      </span>
    </ListRow>
  )
}
