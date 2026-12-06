import { useState } from 'react'
import { plainLine, type MailItem, type MailOpened } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { bubbleLook } from '../../components/bubble.js'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { Fold } from '../../components/Fold.js'
import { IconButton } from '../../components/IconButton.js'
import { StepIcon } from '../../components/icons.js'
import { Pill } from '../../components/Pill.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { useStore } from '../../store/store.js'
import { useSendKey } from '../session/useSendKey.js'
import { Markdown } from '../session/Markdown.js'
import { choicesLabel, mailStateLabel } from './mailLabels.js'
import { replyMode } from './replyMode.js'

/**
 * One mail open in the Inbox (design §8): the mail it answers above it, its replies under it, oldest first, as the host followed the reply
 * links when it was read. Others' words go under their name through the session view's `Markdown` (#2228: no raw HTML, links as there); the
 * person's stay plain text. A mail sent to the person takes their reply (no needs-reply switch: a reply needs none, design §8) and, while it
 * waits on them, Done.
 */
export function MailView({ opened, onOpenSession }: { opened: MailOpened; onOpenSession: (sessionId: string) => void }) {
  const back = useStore((s) => s.closeMail)
  const done = useStore((s) => s.doneMail)
  const { mail: m, answers, replies } = opened
  const theirs = m.to.kind === 'person' && m.sender.kind !== 'centralu'
  const waits = m.needsReply && m.to.kind === 'person'
  // The sessions in it, once each, to open from here
  const sessions = [...new Map([answers, m, ...replies].flatMap((x) => (x ? [x.sender, x.to] : [])).filter((p) => p.sessionId !== null).map((p) => [p.address, p])).values()]
  return (
    // The session panel's colours: its floor behind, its bubbles for who said what (`bubbleLook`)
    <div className="flex min-h-0 flex-col bg-surface-floor" data-testid="mail-view">
      <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        {/* The window's own back chevron (App `NavButtons`): one shape for "back" */}
        <IconButton label="Back to the list" onClick={back} testId="mail-back">
          <StepIcon dir={-1} />
        </IconButton>
        <h2 className="min-w-0 truncate text-sm font-medium text-ink" title={plainLine(m.body, 200)}>
          {plainLine(m.body, 80)}
        </h2>
        {/* A new state fades in where the last one stood (docs/design-system.md §9) */}
        {mailStateLabel(m) !== '' && (
          <Pill key={mailStateLabel(m)} size="label" className="cc-fade" data-testid="mail-view-state">
            {mailStateLabel(m)}
          </Pill>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {sessions.map((p) => (
            <Button key={p.address} size="sm" variant="quiet" onClick={() => p.sessionId && onOpenSession(p.sessionId)} data-testid={`mail-open-${p.sessionId}`}>
              Open {partyName(p)}
            </Button>
          ))}
        </span>
      </header>

      <ol className="flex max-h-[calc(40vh/var(--text-zoom))] min-h-0 flex-col gap-2 overflow-y-auto px-4 py-2" data-testid="mail-messages">
        {answers && <Message m={answers} role="answers" />}
        <Message m={m} role="mail" answerable={theirs} replies={replies} />
        {replies.map((r) => (
          <Message key={r.id} m={r} role="reply" />
        ))}
      </ol>

      {theirs && <Reply mail={m} />}
      {/* Done folds away once the mail waits on the person no more, as the reply box stays (docs/design-system.md §9) */}
      <Fold open={waits}>
        <div className="flex items-center gap-1.5 border-t border-line px-4 py-2">
          <Button size="sm" variant="quiet" onClick={() => void done(m.id)} data-testid="mail-done">
            Done
          </Button>
        </div>
      </Fold>
    </div>
  )
}

/** One mail in the view: the one it answers and the replies dim beside the opened one. `answerable`: its choices take a pick */
function Message({ m, role, answerable = false, replies = [] }: { m: MailItem; role: 'answers' | 'mail' | 'reply'; answerable?: boolean; replies?: MailItem[] }) {
  const mine = m.sender.kind === 'person'
  return (
    <li className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'} ${role === 'mail' ? '' : 'opacity-80'}`} data-testid={`mail-message-${role}`}>
      <span className="text-2xs text-ink-faint">
        {partyName(m.sender)} → {partyName(m.to)} · <RelativeAge when={m.createdAt} />
      </span>
      {/* The person's own words stay as they typed them, as in the session view's `ChatRow`; others' are Markdown (#2228). Each in the session's bubble for its side */}
      <div className={`max-w-[85%] break-words rounded-field border px-3 py-2 text-md ${mine ? 'whitespace-pre-wrap' : ''} ${bubbleLook(mine ? 'mine' : 'theirs')}`}>
        {mine ? m.body : <Markdown text={m.body} projectRoot={null} />}
      </div>
      {m.choices && role === 'mail' && <Choices m={m} open={answerable && m.needsReply} replies={replies} />}
    </li>
  )
}

/** A mail's choices (design §5.2): a press sends that choice by its number, once; after a reply the list says what became of them */
function Choices({ m, open, replies }: { m: MailItem; open: boolean; replies: MailItem[] }) {
  const answer = useStore((s) => s.answerMail)
  const [sending, setSending] = useState<number | null>(null)
  if (!m.choices) return null
  // The person's reply that picked one, as the host keeps it
  const pickedBy = replies.find((r) => r.sender.kind === 'person' && r.choice !== null && r.choice.n > 0)?.choice?.n
  const picked = sending ?? pickedBy ?? null
  const pick = async (n: number, words: string) => {
    if (sending !== null) return
    setSending(n)
    await answer(m.id, words, n)
    setSending(null)
  }
  return (
    <div className="w-[85%]">
      <ChoiceList
        choices={m.choices}
        label={choicesLabel(m.answered, picked !== null, open)}
        picked={picked === null ? null : picked - 1}
        locked={sending !== null || !open}
        onPick={(c) => void pick((m.choices?.indexOf(c) ?? -1) + 1, c)}
        testId="mail-choices"
      />
    </div>
  )
}

/** The person's reply to the open mail: words; on mail with choices, words pick none of them (design §5.2) */
function Reply({ mail: m }: { mail: MailItem }) {
  const answer = useStore((s) => s.answerMail)
  const sendKey = useSendKey()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const send = async () => {
    const words = text.trim()
    if (!words || sending) return
    setSending(true)
    const ok = await replyMode(m, answer).send(words)
    setSending(false)
    // What was refused stays in the box, with the host's words in the toast
    if (ok) setText('')
  }
  return (
    <div className="flex items-end gap-2 border-t border-line px-4 py-2">
      <textarea
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => sendKey(e) && void send()}
        placeholder="Reply"
        aria-label="Your reply"
        className="max-h-40 min-w-0 flex-1 resize-none rounded-lg border border-line bg-surface-raised px-3 py-2 text-md text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
        data-testid="mail-reply"
      />
      <Button size="md" variant="primary" disabled={!text.trim()} busy={sending} onClick={() => void send()} data-testid="mail-send">
        Send
      </Button>
    </div>
  )
}
