import { isAssistantKind } from '@cc/protocol/client'
import { useMemo } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { useToolMeta } from '../../store/selectors.js'
import { Button } from '../../components/Button.jsx'
import { OptionRow } from '../../components/OptionRow.jsx'
import { BoundedText } from '../../components/BoundedText.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

export type MessageAskState = { text: string; dropped: number; resolve: (sent: boolean) => void }

export function MessageAsk({
  appTitle,
  projectId,
  ask,
  onAnswer,
}: {
  appTitle: string
  projectId: string
  ask: MessageAskState
  onAnswer: (sessionId: string | null) => void
}) {
  const sessions = useStore((s) => s.sessions)
  const projects = useStore((s) => s.projects)
  const targets = useMemo(() => messageTargets(Object.values(sessions), projectId), [sessions, projectId])
  return (
    <div
      className="absolute inset-x-3 bottom-3 z-20 max-h-[70%] overflow-y-auto rounded-lg border border-line bg-surface-side p-3 shadow-(--shadow-popover)"
      role="dialog"
      aria-label={`${appTitle} wants to send a message`}
      data-testid="pinned-message-ask"
    >
      <p className="text-sm text-ink">{appTitle} wants to send this to a session:</p>
      <AskedText ask={ask} className="mt-2 bg-surface-floor" testId="pinned-message-text" />
      <p className="mt-3 text-xs text-ink-faint">Send to</p>
      {targets.length === 0 ? (
        <p className="mt-1 text-sm text-ink-muted">There is no session to send it to.</p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {targets.map((s) => (
            <li key={s.id}>
              <Target session={s} project={s.projectId ? projectLabelOf(projects, s.projectId) : undefined} onPick={() => onAnswer(s.id)} />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex justify-end">
        <Button variant="ghost" size="md"
          onClick={() => onAnswer(null)}
          data-testid="pinned-message-cancel"
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

export function AskedText({ ask, className, testId }: { ask: MessageAskState; className: string; testId: string }) {
  return (
    <>
      <div className={`overflow-hidden rounded-md border border-line ${className}`}>
        <BoundedText text={ask.text} className="max-h-40 px-2.5 py-2 font-sans text-sm text-ink-muted" testId={testId} />
      </div>
      {ask.dropped > 0 && (
        <p className="mt-1 text-xs text-ink-faint">
          {ask.dropped} non-text part{ask.dropped > 1 ? 's' : ''} will not be sent.
        </p>
      )}
    </>
  )
}

function Target({ session, project, onPick }: { session: SessionSummary; project: string | undefined; onPick: () => void }) {
  const meta = useToolMeta(session.tool)
  const name = isAssistantKind(session.kind) ? 'Assistant' : session.name
  return (
    <OptionRow
      onClick={onPick}
      data-testid={`pinned-message-to-${session.id}`}
    >
      <span className="flex size-[14px] shrink-0 items-center justify-center rounded-sm border border-line-strong text-2xs text-ink">
        {meta.mark}
      </span>
      <NameAndNote note="end" anyLength>
        <span title={name}>{name}</span>
        {project && <span className="text-2xs text-ink-faint">{project}</span>}
      </NameAndNote>
    </OptionRow>
  )
}

export function messageTargets(all: SessionSummary[], projectId: string): SessionSummary[] {
  const rank = (s: SessionSummary) => {
    if (s.projectId === projectId) return 0
    if (isAssistantKind(s.kind)) return 1
    return 2
  }
  return [...all].sort((a, b) => rank(a) - rank(b))
}

export function messageText(content: unknown[]): { text: string; dropped: number } {
  const texts: string[] = []
  let dropped = 0
  for (const c of content) {
    const block = c as { type?: unknown; text?: unknown }
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
    else dropped++
  }
  return { text: texts.join('\n\n').trim(), dropped }
}
