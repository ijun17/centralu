import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronIcon, MarkIcon } from '../../components/icons.jsx'
import { MarkLine } from '../../components/MarkLine.jsx'
import { MailMark } from './MailMark.jsx'
import { audienceShown, audienceText, type NoticeLine } from '../../store/store.js'

function quoted(text: string): ReactNode[] {
  return text.split('`').map((part, i) => (i % 2 === 1 ? <span key={i} className="text-ink-muted">{part}</span> : part))
}

export function NoticeMark({ notice, sessionId }: { notice: NoticeLine; sessionId: string }) {
  if (notice.mail) return <MailMark text={notice.body} delivered={notice.delivered} sent={notice.sent} sessionId={sessionId} />
  const shown = audienceShown(notice)
  return (
    <MarkLine
      icon={<MarkIcon kind="notice" />}
      data-mark="notice"
      data-notice-audience={notice.audience ?? ''}
      folded={<Explanation notice={notice} />}
    >
      <span className="text-ink-muted" data-testid="notice-head">
        {notice.head}
      </span>
      {shown && (
        <>
          {' · '}
          <span className={shown === 'you' ? 'text-ink-muted' : 'text-ink-faint'} data-testid="notice-audience">
            {audienceText(shown)}
          </span>
        </>
      )}
    </MarkLine>
  )
}

function Explanation({ notice }: { notice: NoticeLine }) {
  const [open, setOpen] = useState(false)
  const originalId = useId()
  return (
    <div className="mx-auto flex max-w-[34rem] flex-col items-center pt-1 text-center text-2xs text-ink-faint">
      <p className="max-w-full break-words" data-testid="notice-summary">
        {quoted(notice.body)}
      </p>
      {notice.items?.length ? (
        <ul className="max-w-full" data-testid="notice-items">
          {notice.items.map((it) => (
            <li key={it} className="break-words text-ink-muted">
              {quoted(it)}
            </li>
          ))}
        </ul>
      ) : null}
      {notice.hint && (
        <p className="max-w-full break-words" data-testid="notice-hint">
          {quoted(notice.hint)}
        </p>
      )}
      {notice.original && (
        <button
          type="button"
          className="mt-0.5 inline-flex items-center gap-1 text-ink-faint hover:text-ink-muted"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={originalId}
          data-testid="notice-original-toggle"
        >
          <ChevronIcon open={open} size={10} />
          {notice.from}'s words
        </button>
      )}
      {open && notice.original && (
        <pre
          id={originalId}
          className="mt-1 max-w-full whitespace-pre-wrap break-words border-l border-line pl-2 text-left font-mono text-2xs text-ink-faint"
          data-testid="notice-original"
        >
          {notice.original}
        </pre>
      )}
    </div>
  )
}
