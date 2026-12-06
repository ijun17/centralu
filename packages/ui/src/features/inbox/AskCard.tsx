import { useState } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { TextInput } from '../../components/TextField.js'
import { useSendKey } from '../session/useSendKey.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { choicesLabel } from './mailLabels.js'
import { PartyName } from './PartyName.js'

/**
 * A mail waiting on the person's reply, as a card (#2229, design §8): who sent it and their project, its first four lines (the rest under Open), its choices as buttons,
 * a field for the person's own words (#2327), and Done, so it is answered or set aside without opening it. A press sends that choice by its
 * number; words on mail with choices are "None of these" with the person's words (design §5.2). The card shows the answer while the host
 * takes it and fades out (`useLeavingCards`) when the list drops it. While one answer is on its way the other is locked; a refused one
 * unlocks both and keeps the words.
 */
export function AskCard({ mail: m, active, leaving }: { mail: MailItem; active?: boolean; leaving?: boolean }) {
  const open = useStore((s) => s.openMail)
  const answer = useStore((s) => s.answerMail)
  const done = useStore((s) => s.doneMail)
  const sendKey = useSendKey()
  const project = useStore((s) => {
    const own = m.sender.sessionId === null ? undefined : s.sessions[m.sender.sessionId]
    return own ? projectLabelOf(s.projects, own.projectId) : ''
  })
  // The answer on its way: the choice pressed (its number), or null for words
  const [sending, setSending] = useState<{ picked: number | null } | null>(null)
  const [text, setText] = useState('')
  const wrote = sending?.picked === null
  const send = async (words: string, picked: number | null) => {
    if (sending || !words) return
    setSending({ picked })
    // Words on mail with choices pick none of them (0)
    const choice = picked ?? (m.choices ? 0 : undefined)
    // A refused answer leaves the card to answer again, with the host's words in a toast
    if (!(await answer(m.id, words, choice))) setSending(null)
  }
  return (
    <li
      data-cursor={active || undefined}
      inert={leaving || undefined}
      className={`mx-1 my-1 flex flex-col gap-1.5 rounded-field border border-line px-3 py-2.5 transition-colors ${active ? 'bg-surface-hover/50' : ''} ${leaving ? 'cc-fade-out pointer-events-none' : ''}`}
      data-testid={`mail-ask-${m.id}`}
    >
      {/* Who asks and of which project, as a session row names it; every card waits on the person, so it says no state */}
      <div className="flex items-baseline gap-2">
        <span className={`min-w-0 truncate text-xs text-ink-muted ${m.unread ? 'font-medium' : ''}`} data-testid={`mail-ask-from-${m.id}`}>
          <PartyName party={m.sender} />
        </span>
        {project && (
          <span className="truncate text-xs text-ink-faint" data-testid={`mail-ask-project-${m.id}`}>
            {project}
          </span>
        )}
        <span className="readout ml-auto shrink-0 text-xs text-ink-faint">
          <RelativeAge when={m.createdAt} />
        </span>
      </div>
      <p className="line-clamp-4 whitespace-pre-line text-sm text-ink" data-testid={`mail-ask-text-${m.id}`}>
        {m.body}
      </p>
      {m.choices && (
        <ChoiceList
          choices={m.choices}
          label={choicesLabel(wrote, sending?.picked != null, true)}
          picked={sending?.picked != null ? sending.picked - 1 : null}
          locked={sending !== null}
          onPick={(c) => void send(c, (m.choices?.indexOf(c) ?? -1) + 1)}
          testId={`mail-ask-choices-${m.id}`}
        />
      )}
      {/* The person's own words, one line: a longer answer is written in the mail, under Open */}
      <div className="flex items-center gap-1.5 pt-1">
        <TextInput
          size="sm"
          text="sm"
          surface="raised"
          className="min-w-0 flex-1"
          value={text}
          readOnly={sending !== null}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => sendKey(e) && void send(text.trim(), null)}
          placeholder="Your answer"
          aria-label="Your answer"
          data-testid={`mail-ask-answer-${m.id}`}
        />
        <Button size="sm" disabled={!text.trim() || sending !== null} busy={wrote} onClick={() => void send(text.trim(), null)} data-testid={`mail-ask-send-${m.id}`}>
          Send
        </Button>
        {/* Done: it needs nothing from the person, and leaves this list without a reply; its sender is told (design §5.4) */}
        <Button size="sm" variant="quiet" disabled={sending !== null} onClick={() => void done(m.id)} data-testid={`mail-done-${m.id}`}>
          Done
        </Button>
        <Button size="sm" variant="quiet" onClick={() => void open(m.id)} data-testid={`mail-open-${m.id}`}>
          Open
        </Button>
      </div>
    </li>
  )
}
