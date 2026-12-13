import { ShellBanner } from '@cc/ui'
import { DesktopDialog } from './dialog-layer.js'
import type { ShellHostBuild } from '@cc/platform/tauri'
import { olderBuildText, type BuildBar } from '../../../packages/platform/src/tauri/switch-plan.js'

export function BuildBarView({
  build,
  bar,
  error,
  restarting,
  onRestart,
  onDismiss,
}: {
  build: ShellHostBuild
  bar: BuildBar
  error: string | null
  restarting: boolean
  onRestart: () => void
  onDismiss: () => void
}) {
  if (bar.kind === 'none') return null
  const running = bar.kind === 'other' ? (bar.who === 'host' ? build.host : build.keeper) : undefined
  return (
    <ShellBanner testId="host-other-build" role="status">
      {bar.kind === 'shell' ? (
        <span className="min-w-0 flex-1 truncate" title={bar.detail} data-testid="host-shell-fallback">
          {bar.text}
        </span>
      ) : restarting ? (
        <span className="min-w-0 flex-1 truncate" data-testid="host-restarting">
          Restarting Centralu on this build…
        </span>
      ) : bar.older ? (
        <span
          className="min-w-0 flex-1 truncate"
          title={`Running: ${describeBuild(running)}. This window: ${describeBuild(build.app)}.`}
          data-testid="host-older-build"
        >
          {olderBuildText(build.app, running)}
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">
          {bar.who === 'host'
            ? `The agent host is running ${describeBuild(build.host)}.`
            : `The background keeper is running ${describeBuild(build.keeper)}.`}{' '}
          This window is {describeBuild(build.app)}.
        </span>
      )}
      {error && (
        <span className="min-w-0 max-w-[40%] truncate text-danger" title={error} data-testid="host-restart-error">
          {error}
        </span>
      )}
      {bar.kind === 'other' && !restarting && (
        <button
          className="shrink-0 rounded-md border border-line px-2 py-0.5 text-ink hover:border-line-strong"
          onClick={onRestart}
          data-testid="host-restart-keeper"
        >
          {bar.older ? 'Go back to this build' : 'Restart into this build'}
        </button>
      )}
      {!restarting && (
        <button className="shrink-0 text-ink-faint hover:text-ink" onClick={onDismiss} data-testid="host-bar-dismiss">
          {bar.kind === 'other' ? 'Not now' : 'Dismiss'}
        </button>
      )}
    </ShellBanner>
  )
}

export function RestartKeeperDialog({ loses, onCancel, onConfirm }: { loses: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <DesktopDialog onCancel={onCancel} testId="confirm-restart-keeper" label="Restart Centralu into this build?">
      <p className="text-md text-ink">Restart Centralu into this build?</p>
      <p className="mt-2 text-xs leading-body text-ink-muted">
        The background keeper runs another build than this window. Restarting stops it and starts this build in its place.
      </p>
      <p className="mt-2 text-xs leading-body text-ink-muted" data-testid="confirm-restart-keeper-loses">
        {loses}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink" onClick={onCancel}>
          Not now
        </button>
        <button
          className="rounded-md border border-line-strong bg-danger-bg px-3 py-1 text-sm text-danger hover:border-danger"
          data-testid="confirm-restart-keeper-yes"
          onClick={onConfirm}
        >
          Restart
        </button>
      </div>
    </DesktopDialog>
  )
}

function describeBuild(b: ShellHostBuild['host']): string {
  if (!b) return 'an unknown build'
  const version = b.version ? ` (${b.version})` : ''
  const from = b.bundlePath ? ` from ${b.bundlePath}` : ''
  return `build ${b.commit}${version}${from}`
}
