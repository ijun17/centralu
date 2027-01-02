import { useCallback, useEffect, useState } from 'react'
import { errorMessage, appKeyOf, type TrashedRun } from '@cc/protocol/client'
import { messagesToChat, type ChatItem } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { formatBytes, formatDay, formatDuration } from '../../app/format.js'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { Markdown } from '../session/Markdown.jsx'
import { ReaderMessages } from './ArchiveReaderItem.jsx'
import { SettingsCard } from './SettingsLayout.jsx'
import { Button } from '../../components/Button.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

type RunGroup = { key: string; name: string; projectName: string | null; runs: TrashedRun[] }

const runGroupKey = (r: TrashedRun): string => appKeyOf(r.app.projectId, r.app.id, r.machine)

export const runsHaveRow = (runs: readonly TrashedRun[], id: string): boolean => runs.some((r) => r.runId === id || runGroupKey(r) === id)

export function groupRuns(runs: readonly TrashedRun[]): RunGroup[] {
  const groups = new Map<string, RunGroup>()
  for (const r of runs) {
    const key = runGroupKey(r)
    const g = groups.get(key) ?? { key, name: r.app.name, projectName: r.app.projectName, runs: [] }
    g.runs.push(r)
    groups.set(key, g)
  }
  return [...groups.values()]
}

export function ArchiveRuns({
  runs,
  busy,
  confirming,
  onConfirming,
  onRead,
  onPurge,
}: {
  runs: readonly TrashedRun[]
  busy: boolean
  confirming: string | null
  onConfirming: (key: string | null) => void
  onRead: (run: TrashedRun) => void
  onPurge: (runs: readonly TrashedRun[], at: string) => Promise<void>
}) {
  if (runs.length === 0) return null
  return (
    <div className="space-y-3" data-testid="trash-runs">
      <div className="px-1">
        <h3 className="text-xs font-medium text-ink-muted">Mini app agent runs</h3>
        <p className="mt-0.5 text-xs leading-body text-ink-faint">
          A session a mini app started for its request is deleted once the run ends cleanly; what it did is kept here for 30
          days.
        </p>
      </div>
      {groupRuns(runs).map((g) => (
        <SettingsCard key={g.key} testId={`trash-runs-app-${g.key}`}>
          <div className="flex items-baseline gap-2 px-4 py-2.5">
            <NameAndNote>
              <span className="text-sm text-ink">{g.name}</span>
              <span className="text-2xs text-ink-muted">{g.projectName ?? 'Your mini apps'}</span>
            </NameAndNote>
            <span className="readout text-2xs text-ink-faint">
              {g.runs.length} {g.runs.length === 1 ? 'run' : 'runs'}
            </span>
            <Button variant="ghost" size="sm" className="ml-auto"
              disabled={busy}
              onClick={() => onConfirming(g.key)}
              data-testid={`trash-runs-purge-app-${g.key}`}
            >
              Delete all…
            </Button>
          </div>
          {confirming === g.key && (
            <div className="px-4 pb-3">
              <InlineConfirm
                text={`Delete all ${g.runs.length} kept ${g.runs.length === 1 ? 'run' : 'runs'} of ${g.name} for good? Their requests, answers and conversations leave this machine; the mini app's run log keeps only their status and time. This cannot be undone.`}
                yesLabel="Delete for good"
                tone="danger"
                busy={busy}
                onYes={() => void onPurge(g.runs, g.key).finally(() => onConfirming(null))}
                onNo={() => onConfirming(null)}
                testId="trash-confirm"
              />
            </div>
          )}
          <ul className="divide-y divide-line">
            {g.runs.map((r) => (
              <settings-archived key={r.runId} role="listitem" name={r.sessionName} kind="run" project={g.projectName ?? undefined} time={formatDay(r.startedAt)} className="block px-4 py-3" data-testid={`trash-run-${r.runId}`}>
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 truncate text-sm text-ink">{r.sessionName}</span>
                  <span className="readout ml-auto shrink-0 text-2xs text-ink-faint">{formatDay(r.startedAt)}</span>
                </div>
                <div className="mt-0.5 truncate text-2xs text-ink-muted" data-testid={`trash-run-request-${r.runId}`}>
                  {r.requestPreview}
                </div>
                <div className="mt-0.5 text-2xs text-ink-faint" data-testid={`trash-run-holds-${r.runId}`}>
                  {r.messages} {r.messages === 1 ? 'message' : 'messages'} · {formatBytes(r.bytes)}
                  {r.durationMs !== null && ` · ${formatDuration(r.durationMs)}`}
                  {r.tokens && ` · ${r.tokens.input.toLocaleString()} in / ${r.tokens.output.toLocaleString()} out tokens`}
                </div>
                <div className="-ml-2 mt-1 flex">
                  <Button variant="ghost" size="sm" onClick={() => onRead(r)} data-testid={`trash-run-read-${r.runId}`}>
                    Read
                  </Button>
                  <Button variant="ghost" size="sm"
                    disabled={busy}
                    onClick={() => onConfirming(r.runId)}
                    data-testid={`trash-run-purge-${r.runId}`}
                  >
                    Delete for good…
                  </Button>
                </div>
                {confirming === r.runId && (
                  <InlineConfirm
                    text={`Delete this run of ${g.name} for good? Its request, answer and conversation leave this machine. This cannot be undone.`}
                    yesLabel="Delete for good"
                    tone="danger"
                    busy={busy}
                    onYes={() => void onPurge([r], r.runId).finally(() => onConfirming(null))}
                    onNo={() => onConfirming(null)}
                    testId="trash-confirm"
                  />
                )}
              </settings-archived>
            ))}
          </ul>
        </SettingsCard>
      ))}
    </div>
  )
}

const PAGE = 200

export function ArchiveRunReader({ run, onBack }: { run: TrashedRun; onBack: () => void }) {
  const platform = usePlatform()
  const [head, setHead] = useState<{ request: string; answer: string; output?: unknown } | null>(null)
  const [items, setItems] = useState<ChatItem[] | null>(null)
  const [oldest, setOldest] = useState<number | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const page = useCallback(
    (beforeSeq?: number) => {
      platform.trash
        .readRun({ runId: run.runId, limit: PAGE, beforeSeq, machine: run.machine })
        .then((r) => {
          if (beforeSeq === undefined) setHead({ request: r.request, answer: r.answer, ...(r.output !== undefined ? { output: r.output } : {}) })
          setItems((cur) => [...messagesToChat(r.messages), ...(beforeSeq === undefined ? [] : (cur ?? []))])
          setOldest(r.messages[0]?.seq ?? null)
          setMore(r.messages.length >= PAGE)
        })
        .catch((e: unknown) => setError(errorMessage(e)))
    },
    [platform, run.runId, run.machine],
  )
  useEffect(() => page(), [page])

  return (
    <section data-testid="trash-run-reader">
      <div className="flex items-baseline gap-2">
        <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack} data-testid="trash-reader-back">
          ← Archive
        </Button>
        <span className="min-w-0 truncate text-sm text-ink">{run.sessionName}</span>
        <span className="ml-auto shrink-0 text-2xs text-ink-faint">read-only</span>
      </div>
      {error && <LoadFailed what="the run" error={error} className="mt-2" />}
      {head && (
        <dl className="mt-2 space-y-1.5 text-sm" data-testid="trash-run-head">
          <dt className="text-2xs text-ink-faint">{run.app.name} asked</dt>
          <dd className="rounded-md bg-surface-raised px-2.5 py-1.5 whitespace-pre-wrap text-ink" data-testid="trash-run-asked">
            {head.request}
          </dd>
          <dt className="text-2xs text-ink-faint">The answer</dt>
          <dd data-testid="trash-run-answer">
            {head.answer ? <Markdown text={head.answer} projectRoot={null} /> : <span className="text-ink-faint">No text</span>}
          </dd>
          {head.output !== undefined && (
            <>
              <dt className="text-2xs text-ink-faint">Structured output</dt>
              <dd className="font-mono text-2xs whitespace-pre-wrap text-ink-muted" data-testid="trash-run-output">
                {JSON.stringify(head.output, null, 2)}
              </dd>
            </>
          )}
        </dl>
      )}
      <p className="mt-3 border-t border-line pt-2 text-2xs text-ink-faint">The conversation</p>
      <ReaderMessages items={items} older={more && oldest !== null ? () => page(oldest) : null} nothing="Nothing was said in this run" />
    </section>
  )
}
