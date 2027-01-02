import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { closingFiles, type MailItem } from '@cc/protocol/client'
import { needsAnswer, takesDone, type SessionSummary } from '@cc/core'
import { mailBubble } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import type { OwnRow } from '../../components/ChoiceList.js'
import { Fold } from '../../components/Fold.js'
import { usePresence } from '../../components/presence.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { ReplyBox } from '../session/ReplyBox.js'
import { emptyDraft } from '../session/useReply.js'
import { CompactHeader } from '../session/SessionHeader.js'
import { DOCK_FADE, DOCK_ROOM, MessageDock } from '../session/MessageDock.js'
import { isAtEnd } from '../session/scroll.js'
import { EDGE_FADE_PX, useEdgeFade } from '../../components/useEdgeFade.js'
import { MailFiles } from '../session/MailFiles.js'
import { MailSecrets } from '../session/SecretMark.js'
import { Markdown } from '../session/Markdown.js'
import { MailChoices, answerIn } from '../session/MailChoices.js'
import { ProposalCard } from '../approval/ProposalCard.js'
import { RequestCards } from '../approval/RequestCards.js'
import { LastAnswer } from '../session/LastAnswer.js'
import { MailReports } from '../reports/ReplyReports.js'
import { usePartyName } from '../session/PartyName.js'
import { mailPane } from '../session/mailPane.js'
import type { PaneShows } from './inboxList.js'
import { ContinueButton, opensAs } from './RowActions.js'
import { factText } from '../../page/facts.js'

export function MailView({ shows, onOpenSession, onBack }: { shows: PaneShows; onOpenSession: (id: string) => void; onBack?: () => void }) {
  const { mail: m, about, thread } = shows
  const { reply: theirs, waits, sessionId } = mailPane(m)
  const session = useStore((s) => s.sessions[about?.id ?? sessionId ?? ''])
  const other = usePartyName(theirs ? m.sender : m.to)
  const ownRow = useRef<HTMLButtonElement>(null)
  const [own, setOwn] = useState(() => ({ open: !emptyDraft(m.id), pressed: 0 }))
  const choosing = m.needsReply && !!m.choices
  const line = about && !needsCard(session) ? about : undefined
  const done = usePresence(about ? !!line && takesDone(line) : waits)
  const opens = about?.id ?? session?.id
  const scroller = useRef<HTMLDivElement>(null)
  const chain = thread.length > 1
  const above = thread.findIndex((t) => t.id === m.id)
  useLayoutEffect(() => {
    const el = scroller.current
    const opened = el?.querySelector<HTMLElement>('[data-opened]')
    if (el && opened) el.scrollTop += opened.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop)
  }, [m.id, above, chain])
  useHeldEnd(scroller, thread.length)
  return (
    <mail-pane className="relative flex min-h-0 flex-1 flex-col bg-surface-floor" data-testid="mail-view" data-dock-pane="">
      <CompactHeader
        name={session?.name ?? about?.name ?? other}
        projectId={session?.projectId}
        onBack={onBack}
        actions={
          <>
            {line && <ContinueButton it={line} at="pane" size="sm" />}
            {done.shown && (
              <span className={`flex ${done.leaving ? 'cc-fade-out' : 'cc-fade'}`} inert={done.leaving}>
                <Button
                  size="sm"
                  onClick={() => void (about ? useStore.getState().markDone(about.id) : useStore.getState().doneMail(m.id))}
                  data-testid={about ? `pane-done-${about.id}` : `mail-done-${m.id}`}
                >
                  Done
                </Button>
              </span>
            )}
            {opens && (
              <Button size="sm" onClick={() => onOpenSession(opens)} data-testid={session ? 'pane-open-session' : `pane-open-${opens}`}>
                {about ? opensAs(about) : 'Open session'}
              </Button>
            )}
          </>
        }
      />
      <Thread key={chain ? 'chain' : 'one'} scroller={scroller} shows={shows} session={session} ownRow={theirs ? { ref: ownRow, onPick: () => setOwn({ open: true, pressed: own.pressed + 1 }) } : undefined} />
      {theirs && (
        <MessageDock>
          <Fold open={!choosing || own.open}>
            <ReplyBox
              mail={m}
              own={choosing}
              older={thread.findLast((t) => mailPane(t).reply)?.id !== m.id}
              pressed={own.pressed}
              onClose={() => {
                setOwn({ open: false, pressed: own.pressed + (choosing ? 0 : 1) })
                ownRow.current?.focus()
              }}
            />
          </Fold>
        </MessageDock>
      )}
    </mail-pane>
  )
}

function useHeldEnd(scroller: RefObject<HTMLElement | null>, mails: number) {
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    let held = false
    const note = () => {
      held = isAtEnd(el)
    }
    const ro = new ResizeObserver(() => {
      if (held) el.scrollTop = el.scrollHeight
      note()
    })
    ro.observe(el)
    el.addEventListener('scroll', note, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', note)
    }
  }, [scroller, mails])
}

function Thread({ scroller, shows: { mail: m, about, thread }, session, ownRow }: { scroller: RefObject<HTMLDivElement | null>; shows: PaneShows; session: SessionSummary | undefined; ownRow: OwnRow | undefined }) {
  const fade = useEdgeFade(scroller, [thread])
  return (
    <div className="cc-fade relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className={`flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-2 ${DOCK_ROOM}`} data-testid="mail-message">
        <div className="flex shrink-0 grow flex-col gap-3">
          {thread.map((t) =>
            t.id === m.id ? (
              <MailBubble key={t.id} mail={m} plain={about !== undefined} opened={thread.length > 1}>
                <MailChoices mail={m} open={mailPane(m).reply && m.needsReply} answer={answerIn(thread, m.id)} ownRow={ownRow} className="w-full pt-2" />
              </MailBubble>
            ) : (
              <MailBubble key={t.id} mail={t}>
                <MailChoices mail={t} open={false} answer={answerIn(thread, t.id)} className="w-full pt-2" />
              </MailBubble>
            ),
          )}
          {about && session && <SessionAsk session={session} />}
          {about?.proposal && <ProposalCard proposal={about.proposal} />}
        </div>
      </div>
      <div ref={fade.top} className="cc-edge-fade-top" style={{ height: EDGE_FADE_PX }} aria-hidden />
      <div ref={fade.bottom} className="cc-edge-fade-bottom" style={{ height: DOCK_FADE }} aria-hidden />
    </div>
  )
}

const needsCard = (session: SessionSummary | undefined): boolean => session !== undefined && needsAnswer(session)

function SessionAsk({ session: { id, pendingApproval: approval, pendingQuestions: questions } }: { session: SessionSummary }) {
  return (
    <>
      <RequestCards sessionId={id} approval={approval} questions={questions} />
      {!approval && questions.length === 0 && <LastAnswer sessionId={id} />}
    </>
  )
}

function MailBubble({ mail: m, plain = false, opened = false, children }: { mail: MailItem; plain?: boolean; opened?: boolean; children?: ReactNode }) {
  const mine = m.sender.kind === 'person'
  const own = mine ? closingFiles(m) : null
  const [from, to] = [usePartyName(m.sender), usePartyName(m.to)]
  return (
    <mail-message
      mail={m.id}
      from={from}
      to={to}
      text={factText(own?.text ?? m.body)}
      mine={mine}
      className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}
      data-testid={`mail-bubble-${m.id}`}
      data-opened={opened ? 'true' : undefined}
    >
      <span className={`text-2xs ${opened ? 'text-ink' : 'text-ink-faint'}`} data-testid={`mail-head-${m.id}`}>
        {from} → {to} · <RelativeAge when={m.createdAt} />
      </span>
      <div className={`break-words ${own || plain ? 'whitespace-pre-wrap' : ''} ${mailBubble(mine ? 'mine' : 'theirs')}`}>
        {own || plain ? (own?.text ?? m.body) : <Markdown text={m.body} projectRoot={null} />}
        {own && <MailFiles files={own.attachments} sessionId={m.to.sessionId} />}
        {own && <MailSecrets secrets={own.secrets} />}
      </div>
      <MailReports mail={m} />
      {children}
    </mail-message>
  )
}
