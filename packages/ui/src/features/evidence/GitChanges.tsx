import { useState } from 'react'
import { errorMessage, changedFileCount, type GitFileStatus } from '@cc/protocol/client'
import { pathText } from '../../app/format.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useStore } from '../../store/store.js'
import { TabActions } from '../files/tabActions.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { useLoad } from '../../app/useLoad.js'
import { Button } from '../../components/Button.jsx'
import { Badge } from '../../components/Badge.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { Pill } from '../../components/Pill.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { Tooltip } from '../../components/primitives.jsx'

export function GitChanges({ projectId, denied }: { projectId: string; denied?: boolean }) {
  const platform = usePlatform()
  const openGit = useStore((s) => s.openGit)
  const setToast = useStore((s) => s.setToast)
  const gitStage = useStore((s) => s.gitStage)
  const gitCommit = useStore((s) => s.gitCommit)
  const touched = useGitRefreshKey(projectId)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const status = useLoad(() => platform.git.status({ projectId }), [platform, projectId], [touched])
  const files = status.data
  const refresh = status.reload

  const unstaged = files?.filter((f) => !f.staged) ?? []
  const staged = files?.filter((f) => f.staged) ?? []

  const run = async (fn: () => Promise<void>, verb: string) => {
    setBusy(true)
    try {
      await fn()
      await refresh()
    } catch (e) {
      setToast(`Could not ${verb}: ${errorMessage(e)}`)
    } finally {
      setBusy(false)
      setCancelling(false)
    }
  }

  const cancel = async () => {
    setCancelling(true)
    try {
      await platform.git.cancel({ projectId })
    } catch (e) {
      setCancelling(false)
      setToast(errorMessage(e))
    }
  }

  return (
    <changes-view className="flex min-h-0 flex-1 flex-col border-b border-line" data-testid="evidence-git">
      {files && files.length > 0 && (
        <TabActions>
          <ChangeCount count={changedFileCount(files)} />
          <Button variant="ghost" size="xs" onClick={() => openGit()} data-testid="evidence-git-full">
            Open wide
          </Button>
        </TabActions>
      )}

      {!denied && status.error !== null && (
        <LoadFailed
          what="the changes"
          error={status.error}
          onRetry={() => void refresh()}
          className="px-3 pb-2"
          testId="evidence-git-failed"
        />
      )}
      {denied ? (
        <div className="px-3 pb-2 text-xs leading-body text-ink-muted" data-testid="evidence-git-denied">
          <p>Folder access is off for this project</p>
          <p className="text-ink-faint">
            Turn it on in System Settings, under Privacy & Security, Files and Folders
          </p>
        </div>
      ) : files === undefined ? (
        status.error === null && (
          <SkeletonLines lines={3} className="px-3 pb-2 pt-1" label="Loading the changes" />
        )
      ) : files.length === 0 ? (
        <EmptyState className="px-3 pb-2" testId="evidence-clean">
          No changes
        </EmptyState>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ChangeGroup
              title="Staged"
              files={staged}
              onOpen={openGit}
              busy={busy}
              action={{
                id: 'unstage',
                one: 'Unstage',
                all: 'Unstage all',
                run: (paths) => run(() => gitStage(projectId, paths, true), 'unstage'),
              }}
            />
            <ChangeGroup
              title="Changed"
              files={unstaged}
              onOpen={openGit}
              busy={busy}
              action={{
                id: 'stage',
                one: 'Stage',
                all: 'Stage all',
                run: (paths) => run(() => gitStage(projectId, paths), 'stage'),
              }}
            />
          </div>
        </>
      )}
      {!denied && (files !== undefined || status.error !== null) && (
        <commit-box className="mt-auto block border-t border-line px-3 py-2">
          <TextInput
            size="sm"
            surface="raised"
            className="w-full"
            placeholder="Commit message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            data-testid="evidence-commit-message"
          />
          <div className="mt-1.5 flex gap-1.5">
            <Button
              variant="primary"
              size="sm"
              className="flex-1"
              disabled={busy || !message.trim() || staged.length === 0}
              data-testid="evidence-commit"
              onClick={() =>
                void run(async () => {
                  const r = await gitCommit(projectId, message.trim())
                  setToast(
                    r.ok ? 'Committed' : r.cancelled ? 'Commit cancelled' : failure('commit', r.message),
                  )
                  if (r.ok) setMessage('')
                }, 'commit')
              }
            >
              Commit
            </Button>
            <Button
              size="sm"
              disabled={busy}
              data-testid="evidence-push"
              onClick={() =>
                void run(async () => {
                  const r = await platform.git.push({ projectId })
                  setToast(r.ok ? 'Pushed' : r.cancelled ? 'Push cancelled' : failure('push', r.message))
                }, 'push')
              }
            >
              Push
            </Button>
            {busy && (
              <Button
                size="sm"
                disabled={cancelling}
                data-testid="evidence-git-cancel"
                onClick={() => void cancel()}
              >
                Cancel
              </Button>
            )}
          </div>
        </commit-box>
      )}
    </changes-view>
  )
}

function ChangeGroup({
  title,
  files,
  onOpen,
  busy,
  action,
}: {
  title: string
  files: GitFileStatus[]
  onOpen: (path: string, staged: boolean) => void
  busy: boolean
  action: { id: 'stage' | 'unstage'; one: string; all: string; run: (paths: string[]) => Promise<void> }
}) {
  if (files.length === 0) return null
  return (
    <section data-testid={`evidence-group-${title.toLowerCase()}`}>
      <header className="sticky top-0 flex items-center gap-1.5 bg-surface-side px-3 py-1">
        <Badge as="h4">{title}</Badge>
        <span className="readout text-2xs text-ink-faint">{files.length}</span>
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          disabled={busy}
          onClick={() => void action.run(files.map((f) => f.path))}
          data-testid={`evidence-${action.id}-all`}
        >
          {action.all}
        </Button>
      </header>
      <ul>
        {files.map((f) => (
          <ChangeRow
            key={f.path}
            file={f}
            onOpen={() => onOpen(f.path, f.staged)}
            busy={busy}
            actionId={action.id}
            actionLabel={action.one}
            onAction={() => void action.run([f.path])}
          />
        ))}
      </ul>
    </section>
  )
}

function ChangeRow({
  file,
  onOpen,
  busy,
  actionId,
  actionLabel,
  onAction,
}: {
  file: GitFileStatus
  onOpen: () => void
  busy: boolean
  actionId: 'stage' | 'unstage'
  actionLabel: string
  onAction: () => void
}) {
  const selected = useStore(
    (s) =>
      s.overlay?.kind === 'git' &&
      s.overlay.sub === 'changes' &&
      s.overlay.path === file.path &&
      !!s.overlay.staged === file.staged,
  )
  return (
    <file-row role="listitem" path={file.path} state={CHANGED[file.status]} kind="file" selected={selected} staged={file.staged} className="group/file relative block">
      <button
        className={`flex w-full items-baseline gap-2 px-3 py-1 pr-14 text-left transition-colors ${
          selected ? 'bg-surface-selected text-ink' : 'text-ink-muted hover:bg-surface-hover/20'
        }`}
        onClick={onOpen}
        data-testid={`evidence-file-${file.path}`}
        title={`${file.path} — view diff`}
      >
        <span className="font-mono w-3 shrink-0 text-2xs">{statusMark(file.status)}</span>
        <span className="font-mono truncate text-xs">{pathText(file.path)}</span>
      </button>
      <span className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/file:opacity-100">
        <Tooltip content={`${actionLabel} ${pathText(file.path)}`} align="right">
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={onAction}
            data-testid={`evidence-${actionId}-${file.path}`}
          >
            {actionLabel}
          </Button>
        </Tooltip>
      </span>
    </file-row>
  )
}

function ChangeCount({ count }: { count: number }) {
  return (
    <Tooltip content={`${count} changed ${count === 1 ? 'file' : 'files'}`} align="right">
      <Pill size="label" edge="quiet" data-testid="evidence-change-count">
        <span className="readout">{count}</span>
      </Pill>
    </Tooltip>
  )
}

function failure(verb: string, reason: string | undefined): string {
  return reason ? `Could not ${verb}: ${reason}` : `Could not ${verb}`
}

const CHANGED: Record<GitFileStatus['status'], string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', U: 'conflict', '?': 'added' }

function statusMark(status: GitFileStatus['status']): string {
  return status === '?' ? 'A' : status.toUpperCase()
}

export function useGitRefreshKey(projectId: string): string {
  const touched = useStore((s) => {
    let n = 0
    for (const sess of Object.values(s.sessions)) {
      if (sess.projectId === projectId) n += sess.touchedPaths.length
    }
    return n
  })
  const epoch = useStore((s) => s.gitEpoch[projectId] ?? 0)
  return `${touched}:${epoch}`
}
