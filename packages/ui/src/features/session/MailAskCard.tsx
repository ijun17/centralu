import { useLayoutEffect, useRef, useState } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'
import { EMPTY_DRAFT, useStore } from '../../store/store.js'
import { fitComposerHeight } from './composerFit.js'
import { Markdown } from './Markdown.jsx'

/**
 * Mockup (mail-kinds §4): an open ask to the person, a card at the foot of its session's conversation, in every view. The ask's
 * words, its choices when it has some, and a field of its own: words there are an answer without a choice. A press is the answer
 * with that number. Done is `handled`. The draft is the mail's (`replyDrafts`).
 */
export function MailAskCard({ mail: m }: { mail: MailItem }) {
  const answer = useStore((s) => s.answerMail)
  const done = useStore((s) => s.doneMail)
  const text = useStore((s) => (s.replyDrafts[m.id] ?? EMPTY_DRAFT).text)
  const setDraft = useStore((s) => s.setReplyDraft)
  const [picked, setPicked] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (box.current) fitComposerHeight(box.current)
  }, [text])

  const pick = (choice: string) => {
    if (picked !== null) return
    const n = (m.choices?.indexOf(choice) ?? -1) + 1
    setPicked(n)
    void answer(m.id, choice, n).then((ok) => ok || setPicked(null))
  }
  const send = () => {
    const words = text.trim()
    if (!words || sending) return
    setSending(true)
    void answer(m.id, words).then((ok) => {
      setSending(false)
      if (ok) setDraft(m.id, { text: '', attachments: [] })
    })
  }

  return (
    <WaitingCard pill="Asking you" testId={`mail-ask-card-${m.id}`} subtitle={<>Mail · <RelativeAge when={m.createdAt} /></>}>
      <div className="mt-2 px-3 text-md text-ink">
        <Markdown text={m.body} projectRoot={null} />
      </div>
      {m.choices && (
        <div className="px-3">
          <ChoiceList choices={m.choices} label="Choose one, or answer in your own words" picked={picked === null ? null : picked - 1} locked={picked !== null} onPick={pick} testId={`mail-ask-card-choices-${m.id}`} />
        </div>
      )}
      <div className="mt-3 px-3">
        <textarea
          ref={box}
          rows={2}
          value={text}
          onChange={(e) => setDraft(m.id, { text: e.target.value, attachments: [] })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
          placeholder={m.choices ? 'Or answer in your own words' : 'Your answer'}
          aria-label="Your answer"
          data-testid={`mail-ask-card-field-${m.id}`}
          className="w-full resize-none rounded-field border border-line bg-surface-floor px-2.5 py-2 text-sm text-ink outline-none focus:border-ink-signal"
        />
      </div>
      <WaitingFooter question>
        <Button shape="pill" variant="choice" disabled={!text.trim() || sending} onClick={send} data-testid={`mail-ask-card-send-${m.id}`}>
          {sending ? 'Sending…' : 'Answer'}
        </Button>
        <Button size="sm" variant="quiet" onClick={() => void done(m.id)} data-testid={`mail-ask-card-done-${m.id}`}>
          Done
        </Button>
        <span className="ml-auto text-xs text-ink-faint">Goes to the agent as your answer</span>
      </WaitingFooter>
    </WaitingCard>
  )
}
