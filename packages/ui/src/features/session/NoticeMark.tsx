import { useState } from 'react'
import type { ReactNode } from 'react'
import { MarkIcon } from '../../components/icons.jsx'
import { MarkLine } from '../../components/MarkLine.jsx'
import { MailMark } from './MailMark.jsx'
import { audienceShown, audienceText, type NoticeLine } from '../../store/store.js'
import { Disclosure } from '../../components/Disclosure.jsx'
import { Fold } from '../../components/Fold.jsx'

function quoted(text: string): ReactNode[] {
  return text.split('`').map((part, i) => (i % 2 === 1 ? <span key={i} className="text-ink-muted">{part}</span> : part))
}

export function NoticeMark({ notice, sessionId, arriving = false }: { notice: NoticeLine; sessionId: string; arriving?: boolean }) {
  if (notice.mail) return <MailMark text={notice.body} delivered={notice.delivered} sent={notice.sent} sessionId={sessionId} arriving={arriving} />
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
        <>
          <div className="max-w-full">
            <Disclosure open={open} onToggle={() => setOpen((o) => !o)} data-testid="notice-original-toggle">
              {notice.from}'s words
            </Disclosure>
          </div>
          <Fold open={open}>
            <pre className="whitespace-pre-wrap break-words border-l border-line pl-2 text-left font-mono text-2xs text-ink-faint" data-testid="notice-original">
              {notice.original}
            </pre>
          </Fold>
        </>
      )}
    </div>
  )
}
