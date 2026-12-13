import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { errorMessage, type GitBranch, type GitFileStatus } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { useStore } from '../../store/store.js'
import { useProjectMachine } from '../../store/selectors.js'
import { useRemoteIde } from '../machines/remoteIde.js'
import { useVirtualCopy } from '../viewer/useVirtualCopy.js'
import { Button } from '../../components/Button.jsx'
import { Badge } from '../../components/Badge.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { diffFileLabel, diffPlaceAt, renderableDiffRows, type DiffPlace } from './diff.js'

type SubTab = 'changes' | 'history' | 'branches'

const DIFF_TRUNCATED_MESSAGE = '…diff is too large; showing part of it. Open in your IDE to see the rest.'

export function GitPanel({
  projectId,
  initialPath,
  initialStaged,
  initialSha,
  initialSub,
  pick,
}: {
  projectId: string
  initialPath?: string | null
  initialStaged?: boolean
  initialSha?: string | null
  initialSub?: SubTab
  pick: number
}) {
  const sub: SubTab = initialSub ?? 'changes'

  return (
    <section className="flex min-h-0 flex-1 flex-col" data-testid="git-panel">
      {sub === 'changes' && (
        <Changes projectId={projectId} initialPath={initialPath} initialStaged={initialStaged} pick={pick} />
      )}
      {sub === 'history' && <History projectId={projectId} initialSha={initialSha} pick={pick} />}
      {sub === 'branches' && <Branches projectId={projectId} />}
    </section>
  )
}

function Changes({
  projectId,
  initialPath,
  initialStaged,
  pick,
}: {
  projectId: string
  initialPath?: string | null
  initialStaged?: boolean
  pick: number
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const openFile = useStore((s) => s.openFile)
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const [selected, setSelected] = useState<GitFileStatus | null>(null)
  const diff = useLoad(
    () => (selected ? platform.git.diff(projectId, selected.path, selected.staged) : null),
    [platform, projectId, selected],
  )

  const opened = useRef(-1)
  useEffect(() => {
    if (!initialPath || opened.current === pick) return
    opened.current = pick
    let alive = true
    void platform.git
      .status(projectId)
      .then((files) => {
        if (!alive) return
        const hit = files.find(
          (f) => f.path === initialPath && (initialStaged === undefined || f.staged === initialStaged),
        )
        if (hit) setSelected(hit)
      })
      .catch((e: unknown) => alive && setToast(`Could not load diff: ${errorMessage(e)}`))
    return () => {
      alive = false
    }
  }, [pick, initialPath, initialStaged, platform, projectId, setToast])

  return (
    <div className="flex min-h-0 flex-1">
      <DiffView
        path={selected?.path}
        data={diff.data ?? null}
        failure={diff.error === null ? undefined : { what: 'the diff', error: diff.error, onRetry: () => void diff.reload() }}
        emptyHint="Pick a file from the Changes list on the right"
        onOpenInIde={
          remote
            ? remoteIde
              ? async ({ line }) => {
                  if (selected) await remoteIde.open(selected.path, { line })
                }
              : undefined
            : async ({ line }) => {
                if (selected) {
                  try {
                    const { path } = await platform.fs.resolve(projectId, selected.path)
                    await platform.system.openInIde(path, line)
                  } catch (e) {
                    setToast(`Could not open in IDE: ${errorMessage(e)}`)
                  }
                }
              }
        }
        onOpenViewer={selected ? () => openFile(selected.path) : undefined}
        ide={remoteIde ?? undefined}
      />
    </div>
  )
}

function DiffView({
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
            <button
              className="text-xs text-ink-faint hover:text-ink"
              onClick={onOpenViewer}
              data-testid="open-in-viewer"
            >
              Show all
            </button>
          )}
          {onOpenInIde && (
            <button
              className="text-xs text-ink-faint hover:text-ink"
              onClick={() => void onOpenInIde({ file: place.file, line: place.line })}
              data-testid="open-in-ide"
              title={ide?.title}
            >
              {ide?.label ?? 'Open in IDE'}
            </button>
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
            const { kind, body } = rows[v.index]!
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

function History({
  projectId,
  initialSha,
  pick,
}: {
  projectId: string
  initialSha?: string | null
  pick: number
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const request = useMemo(() => ({ sha: initialSha, pick }), [initialSha, pick])
  const detail = useLoad(
    () => (request.sha ? platform.git.commitDetail(projectId, request.sha) : null),
    [platform, projectId, request],
  )

  return (
    <div className="flex min-h-0 flex-1">
      <DiffView
        path={detail.data ? `${detail.data.files.length} files` : initialSha ? initialSha.slice(0, 7) : undefined}
        data={detail.data ? { diff: detail.data.diff, truncated: detail.data.truncated, binary: false } : null}
        failure={detail.error === null ? undefined : { what: 'the commit', error: detail.error, onRetry: () => void detail.reload() }}
        emptyHint="Pick a commit from the History list on the right"
        onOpenInIde={
          remote
            ? remoteIde
              ? async ({ file, line }) => {
                  if (!file) return setToast('Could not tell which file this line belongs to')
                  await remoteIde.open(file, { line })
                }
              : undefined
            : async ({ file, line }) => {
                if (!file) {
                  setToast('Could not tell which file this line belongs to')
                  return
                }
                try {
                  const { path } = await platform.fs.resolve(projectId, file)
                  await platform.system.openInIde(path, line)
                } catch (e) {
                  setToast(`Could not open in IDE: ${errorMessage(e)}`)
                }
              }
        }
        ide={remoteIde ?? undefined}
      />
    </div>
  )
}

function Branches({ projectId }: { projectId: string }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const gitCheckout = useStore((s) => s.gitCheckout)
  const loaded = useLoad<GitBranch[]>(() => platform.git.branches(projectId), [platform, projectId])
  const branches = loaded.data ?? null
  const load = () => void loaded.reload()
  const [pending, setPending] = useState<{ branch: string; conflicts: string[] } | null>(null)

  const attempt = async (branch: string) => {
    const dry = await platform.git.checkout(projectId, branch, true)
    if (!dry.ok && dry.conflicts.length > 0) {
      setPending({ branch, conflicts: dry.conflicts })
      return
    }
    await doCheckout(branch)
  }

  const doCheckout = async (branch: string) => {
    const res = await gitCheckout(projectId, branch)
    setPending(null)
    if (res.ok) {
      setToast(`Switched to ${branch}`)
      load()
    } else setToast(res.message ?? 'Could not switch')
  }

  const local = (branches ?? []).filter((b) => !b.remote)
  const remote = (branches ?? []).filter((b) => b.remote)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="git-branches">
      {pending && (
        <div className="border-b border-line bg-surface-raised p-3" data-testid="checkout-warning">
          <p className="text-sm text-ink">Switching to {pending.branch} may affect the changes below.</p>
          <ul className="readout mt-1.5 max-h-24 overflow-y-auto text-xs text-ink-muted">
            {pending.conflicts.slice(0, 10).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <div className="mt-2 flex gap-1.5">
            <Button variant="primary" size="md" onClick={() => void doCheckout(pending.branch)} data-testid="checkout-proceed">
              Switch anyway
            </Button>
            <Button variant="ghost" size="md" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {loaded.error !== null && (
        <LoadFailed what="the branches" error={loaded.error} onRetry={load} className="border-b border-line px-2.5 py-1.5" testId="git-branches-failed" />
      )}
      <BranchList title="Local" branches={local} onPick={attempt} />
      <BranchList title="Remote" branches={remote} onPick={attempt} />
    </div>
  )
}

function BranchList({
  title,
  branches,
  onPick,
}: {
  title: string
  branches: GitBranch[]
  onPick: (b: string) => void
}) {
  if (branches.length === 0) return null
  return (
    <div className="border-b border-line" data-testid={`branches-${title.toLowerCase()}`}>
      <Badge as="h3" className="px-2.5 py-1.5">
        {title}
      </Badge>
      <ul>
        {branches.map((b) => (
          <li key={b.name}>
            <button
              className={`flex w-full items-center gap-2 px-2.5 py-1 text-left text-sm transition-colors ${
                b.current ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
              onClick={() => !b.current && onPick(b.name)}
              data-testid={`branch-${b.name}`}
            >
              <span className="w-2.5 shrink-0 text-center text-2xs text-ink-faint">
                {b.current ? '●' : ''}
              </span>
              <span className="truncate">{b.name}</span>
              {b.upstream && (
                <span className="readout ml-auto shrink-0 text-2xs text-ink-faint">→ {b.upstream}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
