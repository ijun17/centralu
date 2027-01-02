import { appKeyOf, type SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { APP_MIME, projectItemMime } from '../../../app/reorder.js'
import { groupRow, pressBeside, rowButton, ROW_END } from '../layout.js'
import { AppHint } from './AppHint.jsx'
import { StopApp } from './StopApp.jsx'
import { MiniappMark } from '../marks/MiniappMark.jsx'
import { GroupToggle } from '../rows/GroupToggle.jsx'
import { foldKeys } from '../rows/groupFold.js'

export function AppRow({
  app,
  project,
  sessions,
  folded,
  onFold,
}: {
  app: ExternalCatalogApp
  project: string
  sessions: SessionSummary[]
  folded: boolean
  onFold: (folded: boolean) => void
}) {
  const openApp = useStore((s) => s.openApp)
  const active = useStore(
    (s) => s.view === 'app' && !!s.focusedApp && appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) === app.key,
  )
  const hidesScreen = useStore((s) => folded && s.view === 'focus' && sessions.some((x) => x.id === s.focusedSessionId))
  const open = () => openApp(app.projectId, app.appId)
  return (
    <app-row
      role="listitem"
      name={app.title}
      project={project}
      state={app.info.status}
      folded={folded}
      selected={active || hidesScreen}
      className={groupRow(1, active || hidesScreen)}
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
          <MiniappMark miniapp={app.info} />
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
        <StopApp app={app} />
      </span>
    </app-row>
  )
}
