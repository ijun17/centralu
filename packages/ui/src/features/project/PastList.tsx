import { useEffect, useRef, type ReactNode } from 'react'
import type { ExternalSession } from '@cc/protocol/client'
import { EmptyState } from '../../components/EmptyState.jsx'
import { RelativeAge } from '../../components/RelativeAge.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import type { PastState } from './usePastConversations.js'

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
      className="max-h-64 overflow-y-auto rounded-md border border-line bg-surface-raised"
      data-testid="past-sessions"
    >
      <PastRow
        selected={!resume}
        onSelect={() => onResume(null)}
        testId="past-new"
        title="Start a new conversation"
        meta=""
      />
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
          <PastRow
            key={s.externalId}
            selected={resume?.externalId === s.externalId}
            onSelect={() => {
              if (s.importedAs) {
                onJump(s.importedAs)
                return
              }
              onResume(s)
            }}
            testId={`past-${s.externalId}`}
            title={s.title}
            meta={<>
              last <RelativeAge when={s.updatedAt} />
              {s.branch && ` · ${s.branch}`}
              {s.importedAs && ' · Already open · click to jump'}
            </>}
          />
        ))}
    </div>
  )
}

function PastRow({
  selected,
  onSelect,
  title,
  meta,
  testId,
}: {
  selected: boolean
  onSelect: () => void
  title: string
  meta: ReactNode
  testId: string
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid={testId}
      aria-pressed={selected}
      className={`flex w-full flex-col gap-0.5 border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        selected
          ? 'border-l-ink-muted bg-surface-hover/40 text-ink'
          : 'border-l-transparent text-ink-muted hover:bg-surface-hover/20 hover:text-ink'
      }`}
    >
      <span className="truncate text-sm leading-tight">{title}</span>
      {meta && <span className="readout truncate text-2xs text-ink-faint">{meta}</span>}
    </button>
  )
}
