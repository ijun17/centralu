import { errorMessage } from '@cc/protocol/client'
import { useState } from 'react'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Badge } from '../../components/Badge.jsx'
import { Button } from '../../components/Button.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { useStore } from '../../store/store.js'
import { userAppMachine, type ExternalCatalogApp } from '../../store/app-catalog.js'

export function AppSecrets({ app }: { app: ExternalCatalogApp }) {
  const slots = app.info.secrets ?? []
  const trouble = app.info.secretsUnreadable
  if (slots.length === 0) return null
  const stuck =
    trouble?.movedTo !== null
      ? null
      : trouble.reason
        ? `The saved secrets file cannot be read: ${trouble.reason}. Nothing is saved until it is fixed or removed`
        : 'The saved secrets file cannot be read, so nothing is saved until it is fixed or removed'
  return (
    <div data-testid="app-secrets">
      {trouble && <SecretsUnreadable movedTo={trouble.movedTo} reason={trouble.reason} />}
      <ul className="space-y-2">
        {slots.map((s) => (
          <SecretRow key={s.name} app={app} name={s.name} set={s.set} stuck={stuck} />
        ))}
      </ul>
      <p className="mt-2 text-xs leading-body text-ink-faint">
        Values stay on this machine and are never shown again. The app gets a new value the next time it starts.
      </p>
    </div>
  )
}

function SecretsUnreadable({ movedTo, reason }: { movedTo: string | null; reason?: string }) {
  return (
    <p className="mb-2 rounded-md border border-danger bg-danger-bg px-2 py-1.5 text-xs leading-body text-ink" role="alert" data-testid="secrets-unreadable">
      {movedTo ? (
        <>
          The saved secrets could not be read{reason ? ` (${reason})` : ''} and were moved to <span className="font-mono">{movedTo}</span> in
          Centralu’s data folder. Enter them again, or restore the file.
        </>
      ) : (
        <>
          The saved secrets file (<span className="font-mono">app-secrets.json</span> in Centralu’s data folder) cannot
          be read{reason ? `: ${reason}` : ''}. Nothing can be saved until it is fixed or removed.
        </>
      )}
    </p>
  )
}

function SecretRow({ app, name, set, stuck }: { app: ExternalCatalogApp; name: string; set: boolean; stuck: string | null }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const refresh = useStore((s) => s.refreshExternalApps)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = !set || editing

  const write = async (value: string | null) => {
    setBusy(true)
    setError(null)
    try {
      await platform.apps.setSecret(app.appId, app.projectId, name, value, userAppMachine(app.info))
      setDraft('')
      setEditing(false)
      setToast(value === null ? `Cleared ${name}` : `Saved ${name}. ${app.title} gets it the next time it starts`)
      void refresh()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="rounded-md border border-line bg-surface-floor px-2.5 py-2" data-testid={`secret-${name}`} data-set={set || undefined}>
      <div className="flex items-center gap-2 text-xs">
        <span className="min-w-0 truncate font-mono text-ink">{name}</span>
        <span className={`readout ml-auto shrink-0 ${set ? 'text-ink-faint' : 'text-ink'}`} data-testid="secret-state">
          {set ? 'Set' : 'Missing'}
        </span>
        {set && !editing && (
          <>
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-ink-faint transition-colors hover:text-ink"
              onClick={() => setEditing(true)}
              disabled={busy}
              data-testid="secret-replace"
            >
              Replace
            </button>
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-ink-faint transition-colors hover:text-ink-signal"
              onClick={() => void write(null)}
              disabled={busy}
              data-testid="secret-clear"
            >
              Clear
            </button>
          </>
        )}
      </div>
      {open && (
        <form
          className="mt-1.5 flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (draft && !busy && stuck === null) void write(draft)
          }}
        >
          <TextInput
            size="sm"
            surface="side"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={set ? 'New value' : 'Value'}
            aria-label={`Value for ${name}`}
            className="min-w-0 flex-1"
            data-testid="secret-input"
          />
          {editing && (
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-1 text-xs text-ink-faint transition-colors hover:text-ink"
              onClick={() => {
                setDraft('')
                setEditing(false)
                setError(null)
              }}
            >
              Cancel
            </button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="shrink-0"
            disabled={!draft || busy || stuck !== null}
            title={stuck ?? undefined}
            data-testid="secret-save"
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </form>
      )}
      {error && (
        <p className="mt-1 break-words text-xs text-ink-muted" role="alert" data-testid="secret-error">
          {error}
        </p>
      )}
    </li>
  )
}

export function SecretsPanel({ app }: { app: ExternalCatalogApp }) {
  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-surface-side" data-testid="secrets-panel" aria-label="Secrets">
      <header className="flex h-8 shrink-0 items-center border-b border-line px-3">
        <Badge readout>Secrets</Badge>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <AppSecrets app={app} />
      </div>
    </aside>
  )
}

export function missingSecrets(app: ExternalCatalogApp | undefined): number {
  return app?.info.secrets?.filter((s) => !s.set).length ?? 0
}
