import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { messageBubble } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { Fold } from '../../components/Fold.js'
import { IconButton } from '../../components/IconButton.js'
import { StepIcon } from '../../components/icons.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { ReplyBox } from '../session/ReplyBox.js'
import { CompactHeader } from '../session/SessionHeader.js'
import { Markdown } from '../session/Markdown.js'
import { choicesLabel } from './mailLabels.js'
import { mailPane } from './inboxList.js'
import { replyMode } from './replyMode.js'
import { useMailPick } from './useMailPick.js'

/**
 * A mail row's pane in the Inbox (owner, 2026-12-10, #2728): the mail and its replies only, never the session's conversation, each
 * in the session's bubble for its side; its choices, and, sent to the person, their reply and, while it waits on them, Done. With a
 * session of this window on the other side, that session's header and Open session. Others' words go through the session view's
 * `Markdown` (#2228); the person's stay plain text. `thread`: the mail's whole reply chain in order when the host sent it (#2817), else the mail
 * and its replies; in a chain the pane opens on the mail asked for, its header line in `ink` (owner, 2026-12-12, #2834).
 */
export function MailView({ mail: m, thread, onOpenSession, onBack }: { mail: MailItem; thread: readonly MailItem[]; onOpenSession: (id: string) => void; onBack?: () => void }) {
  const done = useStore((s) => s.doneMail)
  const { reply: theirs, waits, sessionId } = mailPane(m)
  const session = useStore((s) => (sessionId === null ? undefined : s.sessions[sessionId]))
  const scroller = useRef<HTMLDivElement>(null)
  // The mail asked for is in view when the pane opens (a chain that arrives later opens a new pane, `InboxPane`); a reply after it moves nothing
  const above = thread.findIndex((t) => t.id === m.id)
  useLayoutEffect(() => {
    const el = scroller.current
    const opened = el?.querySelector<HTMLElement>('[data-opened]')
    if (el && opened) el.scrollTop += opened.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop)
  }, [m.id, above])
  return (
    // The session panel's colours: its floor behind, its bubbles for who said what (`messageBubble`)
    <div className="flex min-h-0 flex-1 flex-col bg-surface-floor" data-testid="mail-view">
      {session ? (
        <CompactHeader session={session} onOpenSession={() => onOpenSession(session.id)} onBack={onBack} />
      ) : (
        onBack && (
          <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            {/* The window's own back chevron (App `NavButtons`): one shape for "back" */}
            <IconButton label="Back to the list" onClick={onBack} testId="pane-back">
              <StepIcon dir={-1} />
            </IconButton>
          </header>
        )
      )}

      <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-2" data-testid="mail-message">
        {thread.map((t) =>
          t.id === m.id ? (
            <MailBubble key={t.id} mail={m} opened={thread.length > 1}>
              {m.choices && <Choices m={m} open={theirs && m.needsReply} replies={thread.filter((r) => r.replyTo === m.id)} />}
            </MailBubble>
          ) : (
            // Another mail of the chain says what became of its choices; only the one opened takes a pick
            <MailBubble key={t.id} mail={t}>
              {t.choices && <Choices m={t} open={false} replies={thread.filter((r) => r.replyTo === t.id)} />}
            </MailBubble>
          ),
        )}
      </div>

      {theirs && <Reply mail={m} />}
      {/* Done folds away once the mail waits on the person no more, as the reply box stays (docs/design-system.md §9) */}
      <Fold open={waits}>
        <div className="flex items-center gap-1.5 border-t border-line px-4 py-2">
          <Button size="sm" variant="quiet" onClick={() => void done(m.id)} data-testid={`mail-done-${m.id}`}>
            Done
          </Button>
        </div>
      </Fold>
    </div>
  )
}

/** One mail of the pane: who to whom and when, its words in the session's bubble for its side, and what goes under it; `opened`: the one asked for in a chain */
function MailBubble({ mail: m, opened = false, children }: { mail: MailItem; opened?: boolean; children?: ReactNode }) {
  const mine = m.sender.kind === 'person'
  return (
    <div
      className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}
      data-testid={`mail-bubble-${m.id}`}
      data-opened={opened || undefined}
    >
      <span className={`text-2xs ${opened ? 'text-ink' : 'text-ink-faint'}`} data-testid={`mail-head-${m.id}`}>
        {partyName(m.sender)} → {partyName(m.to)} · <RelativeAge when={m.createdAt} />
      </span>
      {/* The person's own words stay as they typed them, as in the session view's `ChatRow`; others' are Markdown (#2228). Each in the session's bubble for its side */}
      <div className={`max-w-[75%] break-words text-md ${mine ? 'whitespace-pre-wrap' : ''} ${messageBubble(mine ? 'mine' : 'theirs')}`}>
        {mine ? m.body : <Markdown text={m.body} projectRoot={null} />}
      </div>
      {children}
    </div>
  )
}

/** A mail's choices (design §5.2): a press sends that choice by its number, once; after a reply the list says what became of them */
function Choices({ m, open, replies }: { m: MailItem; open: boolean; replies: readonly MailItem[] }) {
  const { picked: sending, pick } = useMailPick(m)
  if (!m.choices) return null
  // The person's reply that picked one, as the host keeps it
  const pickedBy = replies.find((r) => r.sender.kind === 'person' && r.choice !== null && r.choice.n > 0)?.choice?.n
  const picked = sending ?? pickedBy ?? null
  return (
    <div className="w-[85%]">
      <ChoiceList
        choices={m.choices}
        label={choicesLabel(m.answered, picked !== null, open)}
        picked={picked === null ? null : picked - 1}
        locked={sending !== null || !open}
        onPick={pick}
        testId={`mail-ask-choices-${m.id}`}
      />
    </div>
  )
}

/** The person's reply to the mail: the reply box every mail in the Inbox has; on mail with choices, words pick none of them (design §5.2) */
function Reply({ mail: m }: { mail: MailItem }) {
  const answer = useStore((s) => s.answerMail)
  const mode = useMemo(() => replyMode(m, answer), [m, answer])
  return <ReplyBox mode={mode} />
}
