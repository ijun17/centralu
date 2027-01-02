import { useRef, useState } from 'react'
import type { Question, QuestionAnswer } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { stillSending, useStore } from '../../store/store.js'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'
import { factText } from '../../page/facts.js'

export function answersOnPick(questions: Question[]): boolean {
  return questions.length === 1 && !questions[0]!.multiSelect
}

export function QuestionCard({
  sessionId,
  requestId,
  questions,
}: {
  sessionId: string
  requestId: string
  questions: Question[]
}) {
  const answer = useStore((s) => s.answerQuestion)
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [otherOn, setOtherOn] = useState<Record<number, boolean>>({})
  const [otherText, setOtherText] = useState<Record<number, string>>({})
  const [active, setActive] = useState(0)
  const [sending, setSending] = useState(false)
  const [unsure, setUnsure] = useState(false)
  const inFlight = useRef(false)

  const toggle = (qi: number, label: string, multi: boolean) => {
    setPicked((p) => {
      const cur = p[qi] ?? []
      if (!multi) return { ...p, [qi]: [label] }
      return { ...p, [qi]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
    })
    if (!multi) setOtherOn((o) => ({ ...o, [qi]: false }))
  }

  const toggleOther = (qi: number, multi: boolean) => {
    setOtherOn((o) => ({ ...o, [qi]: !o[qi] }))
    if (!multi) setPicked((p) => ({ ...p, [qi]: [] }))
  }

  const answersFor = (qi: number): string[] => {
    const typed = otherOn[qi] ? (otherText[qi] ?? '').trim() : ''
    return [...(picked[qi] ?? []), ...(typed ? [typed] : [])]
  }

  const answered = questions.map((_, i) => answersFor(i).length > 0)
  const ready = answered.every(Boolean)
  const tabbed = questions.length > 1

  const quick = answersOnPick(questions)

  const send = async (answers: QuestionAnswer[]) => {
    if (inFlight.current) return
    inFlight.current = true
    setSending(true)
    const outcome = await answer(sessionId, requestId, answers)
    if (outcome === 'unsure') return setUnsure(true)
    inFlight.current = false
    setSending(false)
  }

  const submit = async () => {
    if (!ready) return
    await send(
      questions.map((q, i) => ({
        question: q.question,
        answers: answersFor(i),
      })),
    )
  }

  const pick = (qi: number, label: string, multi: boolean) => {
    if (quick) {
      if (inFlight.current) return
      toggle(qi, label, multi)
      void send([{ question: questions[qi]!.question, answers: [label] }])
      return
    }
    toggle(qi, label, multi)
  }

  return (
    <WaitingCard
      as="question-card"
      facts={{ text: factText(questions[active]?.question ?? '') }}
      pill="Agent is asking"
      testId="question-card"
      subtitle={tabbed ? `${questions.length} questions` : 'Pick an option'}
    >
      <card-body className="block">
        {tabbed && (
          <nav
            className="mt-2 flex items-center gap-0.5 border-b border-line px-2 pb-1"
            data-testid="question-tabs"
          >
            {questions.map((q, qi) => (
              <button
                key={qi}
                type="button"
                data-testid={`question-tab-${qi}`}
                data-answered={answered[qi] || undefined}
                onClick={() => setActive(qi)}
                className={`flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm transition-colors ${
                  active === qi ? 'bg-surface-hover/50 text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {q.header || `Q${qi + 1}`}
                <span
                  aria-hidden
                  className={`size-1 rounded-full ${answered[qi] ? 'bg-ink-muted' : 'bg-ink-faint/40'}`}
                />
              </button>
            ))}
          </nav>
        )}

        <div className="mt-2 flex flex-col gap-3 px-3">
          {questions.map((q, qi) =>
            tabbed && qi !== active ? null : (
              <div key={qi} className="flex flex-col gap-1.5">
                <div className="flex items-baseline gap-2">
                  {!tabbed && q.header && (
                    <span className="shrink-0 rounded-md bg-surface-selected px-1.5 py-px text-2xs text-ink-faint">
                      {q.header}
                    </span>
                  )}
                  <span className="whitespace-pre-line text-md leading-tight text-ink">{q.question}</span>
                  {q.multiSelect && <span className="shrink-0 text-2xs text-ink-faint">multiple allowed</span>}
                </div>
                <card-choices className="flex flex-col gap-1">
                  {q.options.map((o) => {
                    const on = (picked[qi] ?? []).includes(o.label)
                    return (
                      <button
                        key={o.label}
                        type="button"
                        data-testid="question-option"
                        onClick={() => pick(qi, o.label, q.multiSelect)}
                        className={`rounded-field border px-3 py-2 text-left transition-colors ${
                          on
                            ? 'border-ink-signal bg-surface-selected'
                            : 'border-line hover:bg-surface-selected/50'
                        }`}
                      >
                        <div className="text-sm text-ink">{o.label}</div>
                        {o.description && (
                          <div className="mt-0.5 text-xs leading-tight text-ink-faint">{o.description}</div>
                        )}
                      </button>
                    )
                  })}

                  {!q.choicesOnly && (
                    <button
                      type="button"
                      data-testid="question-other"
                      onClick={() => toggleOther(qi, q.multiSelect)}
                      className={`rounded-field border px-3 py-2 text-left transition-colors ${
                        otherOn[qi]
                          ? 'border-ink-signal bg-surface-selected'
                          : 'border-line hover:bg-surface-selected/50'
                      }`}
                    >
                      <div className="text-sm text-ink-faint">Other — write your own</div>
                    </button>
                  )}

                  {otherOn[qi] && (
                    <textarea
                      data-testid="question-other-input"
                      autoFocus
                      rows={2}
                      value={otherText[qi] ?? ''}
                      onChange={(e) => setOtherText((t) => ({ ...t, [qi]: e.target.value }))}
                      placeholder="Type your answer"
                      className="w-full resize-y rounded-field border border-line bg-surface-floor px-2 py-1.5 text-sm text-ink outline-none focus:border-line-strong"
                    />
                  )}
                </card-choices>
              </div>
            ),
          )}
        </div>

      </card-body>
      <WaitingFooter question>
        <answer-button className="flex">
          <Button shape="pill" variant="choice" data-testid="question-submit" disabled={!ready} aria-disabled={sending || undefined} onClick={() => void submit()}>
            {sending ? 'Sending…' : 'Answer'}
          </Button>
        </answer-button>
        <span className="text-xs text-ink-faint">
          {unsure
            ? stillSending('answer')
            : ready
            ? 'Sends your choice back to the agent'
            : tabbed
              ? `${answered.filter(Boolean).length} of ${questions.length} answered`
              : quick
                ? `Click an option to answer${questions[0]?.choicesOnly ? '' : ', or write your own'}`
                : 'Choose an option'}
        </span>
      </WaitingFooter>
    </WaitingCard>
  )
}
