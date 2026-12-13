import type { Ref } from 'react'
import { useOpenLayer } from '@cc/ui'
import { Button } from '../../../packages/ui/src/components/Button.jsx'
import { Switch } from '../../../packages/ui/src/components/Switch.jsx'
import { COMPLETELY_STOPS, SERVE_COMPLETELY_STOPS } from '../../../packages/platform/src/tauri/switch-plan.js'

export type Stray = { pid: number; command: string; cwd: string }

export function QuitDialog({
  background,
  serve = false,
  strays,
  straysError = null,
  alsoStop,
  error,
  running = 0,
  busy = false,
  dialogRef,
  onAlsoStop,
  onCancel,
  onKeepRunning,
  onQuit,
}: {
  background: boolean | null
  serve?: boolean
  strays: Stray[]
  straysError?: string | null
  alsoStop: boolean
  error: string | null
  running?: number
  busy?: boolean
  dialogRef?: Ref<HTMLDivElement>
  onAlsoStop: (on: boolean) => void
  onCancel: () => void
  onKeepRunning?: () => void
  onQuit: (completely: boolean) => void
}) {
  useOpenLayer()
  const keepsRunning = background === true || serve
  const offersKeep = background === false && running > 0 && onKeepRunning !== undefined
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim-thin" data-testid="confirm-quit" onClick={onCancel}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Quit Centralu?"
        className="w-[400px] rounded-lg border border-line bg-surface-side p-5 shadow-(--shadow-modal) focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-lg font-medium tracking-tight text-ink">Quit Centralu?</p>
        {keepsRunning ? (
          <p className="mt-1.5 text-sm leading-body text-ink-muted" data-testid="confirm-quit-background">
            Quit closes the window and agents keep running in the background. Open Centralu again to come back to
            them, waiting approvals included.{serve && ` ${SERVE_COMPLETELY_STOPS}`}
          </p>
        ) : (
          <p className="mt-1.5 text-sm leading-body text-ink-muted" data-testid="confirm-quit-stops">
            {COMPLETELY_STOPS} Conversations are saved and resume when you come back.
          </p>
        )}
        {offersKeep && (
          <p className="mt-2 text-xs leading-body text-ink-faint" data-testid="confirm-quit-running">
            {running === 1 ? '1 session is' : `${running} sessions are`} busy now. Quit and keep running turns on “Keep
            agents running after Centralu quits” (Settings), so {running === 1 ? 'it goes' : 'they go'} on in the
            background.
          </p>
        )}
        {error && <p className="mt-3 text-xs text-danger">{error}</p>}
        {straysError && (
          <p className="mt-3 text-xs leading-body text-ink-faint" data-testid="quit-strays-unknown">
            Could not check for processes left running in your project folders: {straysError}
          </p>
        )}
        {strays.length > 0 && (
          <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface-raised" data-testid="quit-strays">
            <p className="px-3 pb-1.5 pt-2.5 text-xs text-ink-muted">
              {strays.length} process{strays.length > 1 ? 'es' : ''} started in your project folders will keep
              running
            </p>
            <ul className="max-h-28 overflow-y-auto px-3 pb-2">
              {strays.slice(0, 6).map((s) => (
                <li key={s.pid} className="readout truncate py-0.5 text-2xs text-ink-faint" title={s.cwd}>
                  {s.pid} · {s.command}
                </li>
              ))}
              {strays.length > 6 && <li className="py-0.5 text-2xs text-ink-faint">…and {strays.length - 6} more</li>}
            </ul>
            <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-line px-3 py-2.5 text-sm text-ink">
              Stop them too
              <Switch checked={alsoStop} onChange={(e) => onAlsoStop(e.target.checked)} data-testid="quit-stop-strays" />
            </label>
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} disabled={busy} data-testid="confirm-quit-no" className="flex items-center gap-1.5">
            Cancel <kbd className="keycap">esc</kbd>
          </Button>
          {offersKeep && (
            <Button variant="quiet" onClick={onKeepRunning} busy={busy} busyText="Turning it on…" data-testid="confirm-quit-keep">
              Quit and keep running
            </Button>
          )}
          {keepsRunning && (
            <Button variant="quiet" onClick={() => onQuit(true)} disabled={busy} title={serve ? SERVE_COMPLETELY_STOPS : COMPLETELY_STOPS} data-testid="confirm-quit-stop">
              Quit completely
            </Button>
          )}
          <Button
            variant={keepsRunning ? 'primary' : 'danger'}
            onClick={() => onQuit(false)}
            disabled={busy}
            title={keepsRunning ? 'Close the window; everything keeps running in the background' : COMPLETELY_STOPS}
            data-testid="confirm-quit-yes"
            className="flex items-center gap-1.5"
          >
            {keepsRunning ? 'Quit' : 'Quit completely'} <kbd className="keycap">⏎</kbd>
          </Button>
        </div>
      </div>
    </div>
  )
}
