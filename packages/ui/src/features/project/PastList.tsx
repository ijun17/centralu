import { useEffect, useRef } from 'react'
import type { ExternalSession } from '@cc/protocol/client'
import { EmptyState } from '../../components/EmptyState.jsx'
import { RelativeAge } from '../../components/RelativeAge.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import type { PastState } from './usePastConversations.js'
import { OptionRow } from '../../components/OptionRow.jsx'

export function PastList({
  past,
  resume,
  onResume,
  onJump,
}: {
  past: PastState
  resume: ExternalSession | null
  onResume: (session: ExternalSession | null) => void
  onJump: (sessionId: string) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [resume?.externalId])

  return (
    <div
      ref={listRef}
      className="max-h-64 overflow-y-auto rounded-md border border-line bg-surface-raised p-1"
      data-testid="past-sessions"
    >
      <OptionRow selected={!resume} onClick={() => onResume(null)} data-testid="past-new">
        <span className="truncate">Start a new conversation</span>
      </OptionRow>
      {past.status === 'loading' && (
        <SkeletonLines lines={3} className="px-2.5 py-2" label="Looking for past conversations" testId="past-loading" />
      )}
      {past.status === 'unsupported' && (
        <p
          className="px-2.5 py-2 text-xs leading-body text-ink-faint"
          data-testid="past-unsupported"
        >
          Could not load past conversations — {past.reason}
        </p>
      )}
      {past.status === 'ok' && past.sessions.length === 0 && (
        <EmptyState className="px-2.5 py-2" testId="past-empty">
          No past conversations in this folder.
        </EmptyState>
      )}
      {past.status === 'ok' &&
        past.sessions.map((s) => (
          <OptionRow
            key={s.externalId}
            selected={resume?.externalId === s.externalId}
            onClick={() => {
              if (s.importedAs) {
                onJump(s.importedAs)
                return
              }
              onResume(s)
            }}
            data-testid={`past-${s.externalId}`}
            hint={<PastHint session={s} />}
          >
            <span className="truncate">{s.title}</span>
          </OptionRow>
        ))}
    </div>
  )
}

export function PastHint({ session: s }: { session: ExternalSession }) {
  return (
    <>
      last <RelativeAge when={s.updatedAt} />
      {s.branch && (
        <>
          {' · '}
          <span className="font-mono">{s.branch}</span>
        </>
      )}
      {s.importedAs && ' · Already open · click to jump'}
    </>
  )
}
