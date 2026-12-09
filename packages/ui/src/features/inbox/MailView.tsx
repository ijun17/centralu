import { useMemo } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { bubbleLook } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { Fold } from '../../components/Fold.js'
import { IconButton } from '../../components/IconButton.js'
import { StepIcon } from '../../components/icons.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { ReplyBox } from '../session/ReplyBox.js'
import { Markdown } from '../session/Markdown.js'
import { choicesLabel } from './mailLabels.js'
import { mailPane } from './inboxList.js'
import { replyMode } from './replyMode.js'
import { useMailPick } from './useMailPick.js'

/**
 * One mail with no session of this window to show it in (Centralu's notice, an app's mail), on the Inbox's right (design §8): who
 * to whom, its words, its choices, and, sent to the person, their reply and, while it waits on them, Done. A mail between the person
 * and a session is that session's pane instead. Others' words go through the session view's `Markdown` (#2228: no raw HTML, links as
 * there); the person's stay plain text. `replies`: the host's, when the mail was opened, so the choices say which was picked.
 */
export function MailView({ mail: m, replies, onBack }: { mail: MailItem; replies: readonly MailItem[]; onBack?: () => void }) {
  const done = useStore((s) => s.doneMail)
  const { reply: theirs, waits } = mailPane(m)
  const mine = m.sender.kind === 'person'
  return (
    // The session panel's colours: its floor behind, its bubbles for who said what (`bubbleLook`)
    <div className="flex min-h-0 flex-1 flex-col bg-surface-floor" data-testid="mail-view">
      {onBack && (
        <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          {/* The window's own back chevron (App `NavButtons`): one shape for "back" */}
          <IconButton label="Back to the list" onClick={onBack} testId="pane-back">
            <StepIcon dir={-1} />
          </IconButton>
        </header>
      )}

      <div className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-4 py-2 ${mine ? 'items-end' : 'items-start'}`} data-testid="mail-message">
        <span className="text-2xs text-ink-faint">
          {partyName(m.sender)} → {partyName(m.to)} · <RelativeAge when={m.createdAt} />
        </span>
        {/* The person's own words stay as they typed them, as in the session view's `ChatRow`; others' are Markdown (#2228). Each in the session's bubble for its side */}
        <div className={`max-w-[85%] break-words rounded-field border px-3 py-2 text-md ${mine ? 'whitespace-pre-wrap' : ''} ${bubbleLook(mine ? 'mine' : 'theirs')}`}>
          {mine ? m.body : <Markdown text={m.body} projectRoot={null} />}
        </div>
        {m.choices && <Choices m={m} open={theirs && m.needsReply} replies={replies} />}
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
