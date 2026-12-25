import { appKeyOf, type SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { StopIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { APP_MIME, projectItemMime } from '../reorder.js'
import { groupRow, pressBeside, rowButton, ROW_END } from '../layout.js'
import { AppHint } from './AppHint.jsx'
import { MiniappMark } from '../marks/MiniappMark.jsx'
import { GroupToggle } from '../rows/GroupToggle.jsx'
import { foldKeys } from '../rows/groupFold.js'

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
  const hidesScreen = useStore((s) => folded && s.view === 'focus' && sessions.some((x) => x.id === s.focusedSessionId))
  const busy = app.info.status === 'running' && app.info.busy ? `Running: ${app.info.busy}` : null
  const open = () => openApp(app.projectId, app.appId)
  return (
    <li
      className={groupRow(1, active || hidesScreen)}
      data-level={1}
      data-folded={folded || undefined}
      draggable
      onClick={pressBeside(open)}
      onDragStart={(e) => {
        e.dataTransfer.setData(APP_MIME, app.key)
        e.dataTransfer.setData(projectItemMime(app.projectId), app.projectId)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <button
        type="button"
        onClick={open}
        onKeyDown={foldKeys(sessions.length > 0, folded, onFold)}
        data-testid={`app-row-${app.key}`}
        data-status={app.info.status}
        aria-current={active ? 'page' : undefined}
        title={app.status.reason ?? app.info.description ?? undefined}
        className={rowButton}
      >
        <span className={`shrink-0 ${app.status.runnable ? '' : 'opacity-50'}`}>
          <MiniappMark miniapp={app.info} size={17} />
        </span>
        <span className="truncate">{app.title}</span>
        <AppHint app={app} sessions={sessions} />
      </button>
      {sessions.length > 0 && (
        <GroupToggle
          folded={folded}
          label={`${folded ? 'Show' : 'Hide'} the ${sessions.length === 1 ? 'session' : `${sessions.length} sessions`} of ${app.title}`}
          testId={`app-fold-${app.key}`}
          onToggle={() => onFold(!folded)}
        />
      )}
      <span className={ROW_END}>
        {busy && (
          <IconButton
            label={`Stop ${app.title}: running ${app.info.busy}. It starts again the next time something needs it`}
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId })}
            testId={`app-stop-${app.key}`}
            align="right"
          >
            <StopIcon />
          </IconButton>
        )}
      </span>
    </li>
  )
}
