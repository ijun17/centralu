import { useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { useVirtualCopy } from '../viewer/useVirtualCopy.js'
import { EmptyState } from '../../components/EmptyState.jsx'
import { diffFileLabel, diffPlaceAt, renderableDiffRows, type DiffPlace } from './diff.js'
import { Button } from '../../components/Button.jsx'

const DIFF_TRUNCATED_MESSAGE = '…diff is too large; showing part of it. Open in your IDE to see the rest.'

export function DiffView({
  path,
  data,
  emptyHint,
  onOpenInIde,
  onOpenViewer,
  ide,
  failure,
}: {
  path?: string
  data: { diff: string; truncated: boolean; binary: boolean } | null
  failure?: { what: string; error: string; onRetry: () => void }
  emptyHint?: string
  onOpenInIde?: (target: { file: string | null; line?: number }) => Promise<void>
  onOpenViewer?: () => void
  ide?: { label: string; title: string }
}) {
  const diffText = data?.diff ?? ''
  const rows = useMemo(() => renderableDiffRows(diffText), [diffText])
  const scrollRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const copyLines = useMemo(() => rows.map((r) => ({ text: r.body, prefix: r.marker })), [rows])
  const copyProps = useVirtualCopy({
    scrollRef,
    rowsRef,
    lines: copyLines,
    wholeText: diffText,
    resetKey: path ?? null,
    contentKey: diffText,
    ready: !!path && !data?.binary,
  })
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 17,
    overscan: 24,
  })
  const virtualRows = virtualizer.getVirtualItems()
  const place: DiffPlace = diffPlaceAt(rows, virtualizer.range?.startIndex ?? virtualRows[0]?.index ?? 0)

  if (!path) {
    return (
      <EmptyState as="div" size="sm" className="flex flex-1 items-center justify-center" testId="diff-empty">
        {emptyHint ?? 'Select a file to see its diff'}
      </EmptyState>
    )
  }
  if (data?.binary) {
    return <div className="flex flex-1 items-center justify-center text-sm text-ink-faint">Binary file</div>
  }

  const truncated = Boolean(data?.truncated)

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="diff-view">
      <header className="flex h-[31px] shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="readout truncate text-xs text-ink-muted">{path}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {onOpenViewer && (
            <Button variant="ghost" size="sm"
             
              onClick={onOpenViewer}
              data-testid="open-in-viewer"
            >
              Show all
            </Button>
          )}
          {onOpenInIde && (
            <Button variant="ghost" size="sm"
             
              onClick={() => void onOpenInIde({ file: place.file, line: place.line })}
              data-testid="open-in-ide"
              title={ide?.title}
            >
              {ide?.label ?? 'Open in IDE'}
            </Button>
          )}
        </span>
      </header>
      <div
        ref={scrollRef}
        role="region"
        aria-label="Diff"
        className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-[1.5]"
        tabIndex={0}
        onMouseDown={() => scrollRef.current?.focus()}
        {...copyProps}
      >
        {place.label && (
          <div
            className="sticky left-0 top-0 z-20 border-b border-line bg-surface-raised px-3 py-1"
            data-testid="diff-current-file-band"
            aria-hidden="true"
          >
            <span className="readout text-xs text-ink">{place.label}</span>
          </div>
        )}
        {failure && <LoadFailed className="p-3" what={failure.what} error={failure.error} onRetry={failure.onRetry} testId="diff-failed" />}
        <div ref={rowsRef} className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualRows.map((v) => {
            const row = rows[v.index]
            if (!row) return null
            const { kind, body } = row
            const i = v.index
            if (kind === 'file') {
              const label = diffFileLabel(body)
              return (
                <div
                  key={v.key}
                  data-index={v.index}
                  ref={virtualizer.measureElement}
                  data-diff="file"
                  data-line={i}
                  data-testid="diff-file-band"
                  className="absolute left-0 top-0 w-max min-w-full border-b border-line bg-surface-raised px-3 py-1"
                  style={{ transform: `translateY(${v.start}px)` }}
                >
                  <span data-code className="readout text-xs text-ink">
                    {label}
                  </span>
                </div>
              )
            }
            return (
              <div
                key={v.key}
                data-index={v.index}
                ref={virtualizer.measureElement}
                data-diff={kind}
                data-line={i}
                className={`absolute left-0 top-0 w-max min-w-full ${
                  kind === 'add'
                    ? 'bg-diff-add-bg text-diff-add'
                    : kind === 'del'
                      ? 'bg-diff-del-bg text-diff-del'
                      : kind === 'hunk'
                        ? 'bg-surface-raised/60 text-ink-muted'
                        : 'text-ink-muted'
                }`}
                style={{ transform: `translateY(${v.start}px)` }}
              >
                <span className="inline-block w-4 select-none text-center opacity-70">
                  {kind === 'add' ? '+' : kind === 'del' ? '−' : ''}
                </span>
                <span data-code className="whitespace-pre">
                  {body}
                </span>
              </div>
            )
          })}
        </div>
        {truncated && (
          <p className="p-2 text-xs text-ink-faint" data-testid="diff-truncation">
            {DIFF_TRUNCATED_MESSAGE}
          </p>
        )}
      </div>
    </div>
  )
}
