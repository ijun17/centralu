import { useEffect, useState } from 'react'
import { errorMessage, type AppSnapshot, type AppVersions } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { formatBytes, formatClock, formatDay } from '../../app/format.js'
import { useStore } from '../../store/store.js'
import { userAppMachine, type ExternalCatalogApp } from '../../store/app-catalog.js'
import { Badge } from '../../components/Badge.jsx'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

export function VersionsPanel({ app }: { app: ExternalCatalogApp }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const refresh = useStore((s) => s.refreshExternalApps)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const machine = userAppMachine(app.info)

  const read = useLoad(() => platform.apps.versions({ appId: app.appId, projectId: app.projectId, machine }), [platform, app.appId, app.projectId, machine], [app.info.codeStamp])
  const versions: AppVersions | null = read.data ?? null
  const error = restoreError ?? read.error
  useEffect(() => setRestoreError(null), [read.data])

  const restore = async (snap: AppSnapshot, undo = false) => {
    setBusy(true)
    setRestoreError(null)
    try {
      const before = await platform.apps.versions({ appId: app.appId, projectId: app.projectId, machine })
      const kept = before.kind === 'snapshots' ? before.snapshots : []
      const wasCurrent = kept.find((s) => s.current)
      await platform.apps.restoreVersion({ appId: app.appId, projectId: app.projectId, id: snap.id, machine: userAppMachine(app.info) })
      const now = await platform.apps.versions({ appId: app.appId, projectId: app.projectId, machine }).catch(() => null)
      const copy = now?.kind === 'snapshots' ? now.snapshots.find((s) => s.reason === 'before restore' && !kept.some((k) => k.id === s.id)) : undefined
      const back = wasCurrent && wasCurrent.id !== snap.id ? wasCurrent : copy && copy.id !== snap.id ? copy : null
      const text = `Restored ${app.title} to the version from ${when(snap.at)}`
      setToast(text, !undo && back ? { label: 'Undo', run: () => void restore(back, true) } : undefined)
      void refresh()
      void read.reload()
    } catch (e) {
      setRestoreError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const snaps = versions?.kind === 'snapshots' ? versions.snapshots : []
  const at = snaps.findIndex((s) => s.current)
  const previous = at >= 0 ? snaps[at + 1] : snaps[0]

  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-surface-side" data-testid="versions-panel" aria-label="Versions">
      <header className="flex h-8 shrink-0 items-center border-b border-line px-3">
        <Badge readout>Versions</Badge>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <p className="px-3 py-2 text-xs text-ink-muted" role="alert" data-testid="versions-error">
            {error}
          </p>
        )}
        {versions?.kind === 'git' && <GitHistory versions={versions} />}
        {versions?.kind === 'snapshots' && (
          <>
            <p className="px-3 pt-2 text-xs leading-body text-ink-faint">
              Kept on this machine each time the add-on starts on new code. The last five stay.
            </p>
            {previous && (
              <Button
                variant="primary"
                size="sm"
                className="mx-3 mt-2"
                onClick={() => void restore(previous)}
                busy={busy}
                busyText="Restoring…"
                title="The current files are kept as a version first, and the add-on restarts on the restored code"
                data-testid="versions-restore-previous"
              >
                Restore previous version
              </Button>
            )}
            {snaps.length === 0 && <EmptyState className="px-3 py-3">No versions yet. One is kept the first time the add-on starts.</EmptyState>}
            <ol className="mt-2">
              {snaps.map((s) => (
                <li key={s.id} className="border-b border-line px-3 py-1.5 text-xs" data-testid="version-row" data-current={s.current || undefined}>
                  <div className="flex items-baseline gap-2">
                    <time className="readout shrink-0 text-ink-faint" dateTime={new Date(s.at).toISOString()}>
                      {when(s.at)}
                    </time>
                    <span className="truncate text-ink-muted">{REASON[s.reason] ?? s.reason}</span>
                    {s.current ? (
                      <span className="readout ml-auto shrink-0 text-ink" data-testid="version-current">
                        current
                      </span>
                    ) : (
                      <Button variant="ghost" size="sm" className="ml-auto shrink-0"
                        onClick={() => void restore(s)}
                        disabled={busy}
                        data-testid="version-restore"
                      >
                        Restore
                      </Button>
                    )}
                  </div>
                  <p className="mt-0.5 text-ink-faint">
                    {s.files} files · {formatBytes(s.bytes)}
                  </p>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </aside>
  )
}

function GitHistory({ versions }: { versions: Extract<AppVersions, { kind: 'git' }> }) {
  return (
    <div data-testid="versions-git">
      <p className="px-3 pt-2 text-xs leading-body text-ink-faint">
        {versions.repo
          ? 'This add-on lives in the project, so git keeps its versions. Commits that touched it, newest first; restore with git.'
          : 'This project is not a git repository, so there is no history for this add-on.'}
      </p>
      {versions.repo && versions.commits.length === 0 && <EmptyState className="px-3 py-3">No commits touch this add-on yet.</EmptyState>}
      <ol className="mt-2">
        {versions.commits.map((c) => (
          <li key={c.sha} className="border-b border-line px-3 py-1.5 text-xs" data-testid="version-commit">
            <div className="flex items-baseline gap-2">
              <span className="readout shrink-0 text-ink-faint">{c.shortSha}</span>
              <span className="min-w-0 truncate text-ink-muted" title={c.subject}>
                {c.subject}
              </span>
            </div>
            <p className="mt-0.5 text-ink-faint">
              {c.author} · {when(c.when)}
            </p>
          </li>
        ))}
      </ol>
    </div>
  )
}

const REASON: Record<string, string> = {
  started: 'Started on new code',
  imported: 'As imported',
  'before restore': 'Before a restore',
}

const when = (at: number): string => `${formatDay(at)}, ${formatClock(at)}`

