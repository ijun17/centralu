import { appKeyOf, isAway, type SessionSummary } from '@cc/core'
import type { ExternalAppStatus } from '@cc/protocol/client'
import { appSessionsNeedAttention } from '../tree.js'
import { useStore } from '../../../store/store.js'
import { AddonIcon } from '../../../components/AddonIcon.jsx'
import { StopIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { isRemoteUserApp, type ExternalCatalogApp } from '../../../store/app-catalog.js'
import { MachineBadge, MachineBadgePlaceholder, useBadgePlace } from '../../machines/MachineTag.jsx'
import { APP_MIME, projectItemMime } from '../reorder.js'
import { INDENT, rowButton } from '../layout.js'
import { GroupToggle } from '../rows/GroupToggle.jsx'
import { foldKeys } from '../rows/groupFold.js'

const APP_HINT: Partial<Record<ExternalAppStatus, string>> = {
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
  const remote = isRemoteUserApp(app.info)
  const machine = remote ? (app.info.machine ?? null) : null
  const active = useStore(
    (s) => s.view === 'app' && !!s.focusedApp && appKeyOf(s.focusedApp.projectId, s.focusedApp.appId, s.focusedApp.machine) === app.key,
  )
  const waitsForYou = appSessionsNeedAttention(sessions)
  const busy = app.info.status === 'running' && app.info.busy ? `Running: ${app.info.busy}` : null
  const hint = waitsForYou ? 'asks you' : APP_HINT[app.info.status]
  const projectId = app.projectId
  const away = useStore((s) => isAway({ machine }, s.machines))
  const { ref: badgePlace, at: badgeAt } = useBadgePlace()
  return (
    <li
      className={`relative ${INDENT[1]} pr-1.5 ${away ? 'opacity-60' : ''}`}
      data-level={1}
      data-folded={folded || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(APP_MIME, app.key)
        if (projectId) e.dataTransfer.setData(projectItemMime(projectId), projectId)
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
        onClick={() => openApp(app.projectId, app.appId, { machine })}
        onKeyDown={foldKeys(sessions.length > 0, folded, onFold)}
        data-testid={`app-row-${app.key}`}
        data-status={app.info.status}
        aria-current={active ? 'page' : undefined}
        title={app.status.reason ?? app.info.description ?? undefined}
        className={rowButton(active, busy ? 'pr-9' : 'pr-3')}
      >
        <span className={`flex size-[17px] shrink-0 items-center justify-center ${app.status.runnable ? '' : 'opacity-50'}`}>
          <AddonIcon addon={app.info} />
        </span>
        <span className="truncate">{app.title}</span>
        {machine && <MachineBadgePlaceholder ref={badgePlace} machine={machine} />}
        {hint && (
          <span
            className={`readout ml-auto shrink-0 text-2xs ${waitsForYou || app.status.tone === 'alert' ? 'text-ink' : 'text-ink-faint'}`}
            data-testid="app-row-hint"
            data-asking={waitsForYou || undefined}
          >
            {hint}
          </span>
        )}
      </button>
      {busy && (
        <span className="absolute right-2 top-1/2 flex -translate-y-1/2">
          <IconButton
            label={`Stop ${app.title}: running ${app.info.busy}. It starts again the next time something needs it`}
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId, machine })}
            testId={`app-stop-${app.key}`}
            align="right"
          >
            <StopIcon />
          </IconButton>
        </span>
      )}
      {machine && (
        <MachineBadge
          machine={machine}
          testId={`app-machine-${app.key}`}
          className={`absolute ${badgeAt ? '' : 'invisible'}`}
          style={badgeAt ? { left: badgeAt.left, top: badgeAt.top } : undefined}
        />
      )}
    </li>
  )
}
