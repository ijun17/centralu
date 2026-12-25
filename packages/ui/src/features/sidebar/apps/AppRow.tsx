import { appKeyOf, type SessionSummary } from '@cc/core'
import type { MiniappStatus } from '@cc/protocol/client'
import { appSessionsNeedAttention } from '../tree.js'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { miniappStateClass } from '../../../components/miniapp-state.js'
import { MiniappIcon } from '../../../components/MiniappIcon.jsx'
import { StopIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { APP_MIME, projectItemMime } from '../reorder.js'
import { INDENT, rowButton } from '../layout.js'
import { GroupToggle } from '../rows/GroupToggle.jsx'
import { foldKeys } from '../rows/groupFold.js'

const APP_HINT: Partial<Record<MiniappStatus, string>> = {
  starting: 'starting',
  crashed: 'crashed',
  failed: 'failed',
  untrusted: 'not trusted',
  invalid: 'invalid',
  unconfirmed: 'not enabled',
}

export function AppRow({
  app,
  sessions,
  folded,
  onFold,
}: {
  app: ExternalCatalogApp
  sessions: SessionSummary[]
  folded: boolean
  onFold: (folded: boolean) => void
}) {
  const openApp = useStore((s) => s.openApp)
  const stopApp = useStore((s) => s.stopApp)
  const active = useStore(
    (s) => s.view === 'app' && !!s.focusedApp && appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) === app.key,
  )
  const selected = useSelectedSessionId()
  const hidesScreen = folded && sessions.some((s) => s.id === selected)
  const waitsForYou = appSessionsNeedAttention(sessions)
  const busy = app.info.status === 'running' && app.info.busy ? `Running: ${app.info.busy}` : null
  const hint = waitsForYou ? 'asks you' : APP_HINT[app.info.status]
  return (
    <li
      className={`relative ${INDENT[1]}`}
      data-level={1}
      data-folded={folded || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(APP_MIME, app.key)
        e.dataTransfer.setData(projectItemMime(app.projectId), app.projectId)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      {sessions.length > 0 && (
        <GroupToggle
          folded={folded}
          label={`${folded ? 'Show' : 'Hide'} the ${sessions.length === 1 ? 'session' : `${sessions.length} sessions`} of ${app.title}`}
          testId={`app-fold-${app.key}`}
          onToggle={() => onFold(!folded)}
        />
      )}
      <button
        type="button"
        onClick={() => openApp(app.projectId, app.appId)}
        onKeyDown={foldKeys(sessions.length > 0, folded, onFold)}
        data-testid={`app-row-${app.key}`}
        data-status={app.info.status}
        aria-current={active ? 'page' : undefined}
        title={app.status.reason ?? app.info.description ?? undefined}
        className={rowButton(active || hidesScreen, busy ? 'pr-9' : 'pr-3')}
      >
        <span className={`flex size-[17px] shrink-0 items-center justify-center ${app.status.runnable ? '' : 'opacity-50'}`}>
          <MiniappIcon miniapp={app.info} />
        </span>
        <span className="truncate">{app.title}</span>
        {hint && (
          <span
            className={miniappStateClass(waitsForYou || app.status.tone === 'alert')}
            data-testid="app-row-hint"
            data-asking={waitsForYou || undefined}
          >
            {hint}
          </span>
        )}
      </button>
      {busy && (
        <span className="absolute right-1.5 top-1/2 flex -translate-y-1/2">
          <IconButton
            label={`Stop ${app.title}: running ${app.info.busy}. It starts again the next time something needs it`}
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId })}
            testId={`app-stop-${app.key}`}
            align="right"
          >
            <StopIcon />
          </IconButton>
        </span>
      )}
    </li>
  )
}
