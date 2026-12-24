import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { closingFiles, type MailItem } from '@cc/protocol/client'
import { needsAnswer, partyName, type SessionSummary } from '@cc/core'
import { messageBubble } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import { Fold } from '../../components/Fold.js'
import { IconButton } from '../../components/IconButton.js'
import { StepIcon } from '../../components/icons.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { ReplyBox } from '../session/ReplyBox.js'
import { CompactHeader } from '../session/SessionHeader.js'
import { MailFiles } from '../session/MailFiles.js'
import { MailSecrets } from '../session/SecretMark.js'
import { Markdown } from '../session/Markdown.js'
import { MailChoices, pickedIn } from './MailChoices.js'
import { ApprovalCard } from '../approval/ApprovalCard.js'
import { QuestionCard } from '../approval/QuestionCard.js'
import { LastAnswer } from '../session/LastAnswer.js'
import { MailReports } from '../reports/ReplyReports.js'
import { mailPane, type PaneShows } from './inboxList.js'
import { RowActions } from './RowActions.js'
import { replyMode } from './replyMode.js'

export function MailView({ shows: { mail: m, about, thread }, onOpenSession, onBack }: { shows: PaneShows; onOpenSession: (id: string) => void; onBack?: () => void }) {
  const done = useStore((s) => s.doneMail)
  const { reply: theirs, waits, sessionId } = mailPane(m)
  const session = useStore((s) => s.sessions[about?.id ?? sessionId ?? ''])
  const scroller = useRef<HTMLDivElement>(null)
  const chain = thread.length > 1
  const above = thread.findIndex((t) => t.id === m.id)
  useLayoutEffect(() => {
    const el = scroller.current
    const opened = el?.querySelector<HTMLElement>('[data-opened]')
    if (el && opened) el.scrollTop += opened.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop)
  }, [m.id, above, chain])
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-floor" data-testid="mail-view">
      {session ? (
        <CompactHeader session={session} onOpenSession={() => onOpenSession(session.id)} onBack={onBack} />
      ) : (
        onBack && (
          <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            <IconButton label="Back to the list" onClick={onBack} testId="pane-back">
              <StepIcon dir={-1} />
            </IconButton>
          </header>
        )
      )}

      <div key={chain ? 'chain' : 'one'} ref={scroller} className="cc-fade flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-2" data-testid="mail-message">
        {thread.map((t) =>
          t.id === m.id ? (
            <MailBubble key={t.id} mail={m} plain={about !== undefined} opened={chain}>
              <MailChoices mail={m} open={theirs && m.needsReply} pickedBefore={pickedIn(thread, m.id)} className="w-[85%] pt-2" />
            </MailBubble>
          ) : (
            <MailBubble key={t.id} mail={t}>
              <MailChoices mail={t} open={false} pickedBefore={pickedIn(thread, t.id)} className="w-[85%] pt-2" />
            </MailBubble>
          ),
        )}
        {about && session && <SessionAsk session={session} />}
      </div>

      {about && !needsCard(session) && <RowActions it={about} at="pane" onOpen={() => onOpenSession(about.id)} className="border-t border-line px-4 py-2" />}
      {theirs && <Reply mail={m} />}
      <Fold open={waits}>
        <div className="flex items-center gap-1.5 border-t border-line px-4 py-2">
          <Button size="sm" onClick={() => void done(m.id)} data-testid={`mail-done-${m.id}`}>
            Done
          </Button>
        </div>
      </Fold>
    </div>
  )
}

const needsCard = (session: SessionSummary | undefined): boolean => session !== undefined && needsAnswer(session)

function SessionAsk({ session: { id, pendingApproval: approval, pendingQuestions: questions } }: { session: SessionSummary }) {
  return (
    <>
      {approval && <ApprovalCard sessionId={id} requestId={approval.requestId} detail={approval.detail} />}
      {questions.map((q) => (
        <QuestionCard key={q.requestId} sessionId={id} requestId={q.requestId} questions={q.questions} />
      ))}
      {!approval && questions.length === 0 && <LastAnswer sessionId={id} />}
    </>
  )
}

function MailBubble({ mail: m, plain = false, opened = false, children }: { mail: MailItem; plain?: boolean; opened?: boolean; children?: ReactNode }) {
  const mine = m.sender.kind === 'person'
  const own = mine ? closingFiles(m) : null
  return (
    <div
      className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}
      data-testid={`mail-bubble-${m.id}`}
      data-opened={opened || undefined}
    >
      <span className={`text-2xs ${opened ? 'text-ink' : 'text-ink-faint'}`} data-testid={`mail-head-${m.id}`}>
        {partyName(m.sender)} → {partyName(m.to)} · <RelativeAge when={m.createdAt} />
      </span>
      <div className={`max-w-[75%] break-words text-md ${own || plain ? 'whitespace-pre-wrap' : ''} ${messageBubble(mine ? 'mine' : 'theirs')}`}>
        {own || plain ? (own?.text ?? m.body) : <Markdown text={m.body} projectRoot={null} />}
        {own && <MailFiles files={own.attachments} sessionId={m.to.sessionId} />}
        {own && <MailSecrets secrets={own.secrets} />}
      </div>
      <MailReports mail={m} />
      {children}
    </div>
  )
}

function Reply({ mail: m }: { mail: MailItem }) {
  const answer = useStore((s) => s.answerMail)
  const mode = useMemo(() => replyMode(m, answer), [m, answer])
  return <ReplyBox mode={mode} />
}
