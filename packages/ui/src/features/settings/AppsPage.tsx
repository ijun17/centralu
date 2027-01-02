import { TrustProjectButton } from '../project/TrustCard.jsx'
import { useState, type ReactNode } from 'react'
import { appKeyOf, explainGridSpan } from '@cc/core'
import type { MiniappInfo } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { Button } from '../../components/Button.jsx'
import { miniappStateClass } from '../../components/miniapp-state.js'
import { appStatus, useAppCatalog, type AppStatusView, type ExternalCatalogApp } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { useMachineName } from '../../store/selectors.js'
import { MiniappSecrets, missingSecrets } from '../pinned-miniapp/MiniappSecrets.jsx'
import { SpanButton } from '../../components/SpanPicker.jsx'
import { RunsHereLine } from './AppSwitchLines.jsx'
import { UsedInLine } from './UsedInLine.jsx'
import { Fold } from '../../components/Fold.jsx'
import { SettingsCard, SettingsEmpty, SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { Disclosure } from '../../components/Disclosure.jsx'

export function AppsPage() {
  const catalog = useAppCatalog()
  const projects = useStore((s) => s.projects)
  const unplaced = useStore((s) => s.unplacedMiniapps)
  const none = catalog.external.length === 0 && unplaced.length === 0
  return (
    <SettingsPage
      testId="settings-apps"
      title="Mini apps"
      lead="Mini apps found in your projects, and how each one is doing."
    >
      {none && (
        <SettingsCard>
          <SettingsEmpty testId="settings-apps-empty">No mini apps yet.</SettingsEmpty>
        </SettingsCard>
      )}
      {!none && (
        <div className="space-y-6" data-testid="settings-external-apps">
          {Object.entries(catalog.byProject).map(([pid, apps]) => (
            <SettingsGroup key={pid} title={projectLabelOf(projects, pid)}>
              <ul className="divide-y divide-line">
                {apps.map((a) => (
                  <ExternalAppRow key={a.key} app={a} project={projectLabelOf(projects, pid)} />
                ))}
              </ul>
            </SettingsGroup>
          ))}
          {unplaced.length > 0 && (
            <SettingsGroup title="In no project">
              <ul className="divide-y divide-line">
                {unplaced.map((a) => (
                  <UnplacedRow key={`${a.machine ?? ''}:${a.dir}`} app={a} />
                ))}
              </ul>
            </SettingsGroup>
          )}
        </div>
      )}
    </SettingsPage>
  )
}

function UnplacedRow({ app }: { app: MiniappInfo }) {
  const status = appStatus(app)
  const machineName = useMachineName(app.machine)
  return (
    <settings-app role="listitem" name={app.appId} state={app.status} className="block px-4 py-3" data-testid={`external-app-${appKeyOf(null, app.appId)}`}>
      <RowHead title={app.appId} aside={machineName} status={status} />
      <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-body text-ink-muted" data-testid="external-app-reason">
        {status.reason}
      </p>
    </settings-app>
  )
}

function RowHead({ title, aside, status }: { title: string; aside: ReactNode; status: AppStatusView }) {
  return (
    <div className="flex items-center gap-2 text-sm text-ink">
      <span className="truncate">{title}</span>
      {aside && <span className="text-2xs text-ink-faint">{aside}</span>}
      <span
        key={status.label}
        className={`cc-setup-swap ${miniappStateClass(status.tone === 'alert')}`}
        data-testid="external-app-status"
      >
        {status.label}
      </span>
    </div>
  )
}

function ExternalAppRow({ app, project }: { app: ExternalCatalogApp; project: string }) {
  const { status } = app
  const stopApp = useStore((s) => s.stopApp)
  const busy = app.info.status === 'running' ? (app.info.busy ?? null) : null
  const [reason, setReason] = useState(status.reason)
  if (status.reason !== null && status.reason !== reason) setReason(status.reason)
  return (
    <settings-app role="listitem" name={app.title} project={project} state={app.info.status} className="block px-4 py-3" data-testid={`external-app-${app.key}`}>
      <RowHead title={app.title} aside={<span className="font-mono">{app.appId}</span>} status={status} />
      {busy && (
        <div className="mt-1 flex items-center gap-2 text-xs text-ink-muted" data-testid="external-app-busy">
          <span className="min-w-0 truncate">Running: {busy}</span>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId })}
            data-testid="external-app-stop"
          >
            Stop
          </Button>
        </div>
      )}
      <Fold open={status.reason !== null}>
        <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-body text-ink-muted" data-testid="external-app-reason">
          {status.reason ?? reason}
        </p>
      </Fold>
      {app.info.status === 'untrusted' && (
        <TrustProjectButton projectId={app.projectId} testId="external-app-trust" className="mt-1.5" />
      )}
      <SecretsLine app={app} />
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 empty:hidden">
        <RunsHereLine app={app} />
        {app.info.root && app.info.usedIn && <UsedInLine app={app} usedIn={app.info.usedIn} />}
        <GridSpanLine app={app} />
      </div>
    </settings-app>
  )
}

function GridSpanLine({ app }: { app: ExternalCatalogApp }) {
  const setting = useStore((s) => s.appSpans[appKeyOf(app.projectId, app.appId)])
  const setAppSpan = useStore((s) => s.setAppSpan)
  if (!app.info.home) return null
  const current = explainGridSpan(undefined, setting, app.info.span)
  const fallback = explainGridSpan(undefined, undefined, app.info.span)
  return (
    <div className="flex items-center gap-2 text-xs text-ink-faint">
      <span>Size on the grid</span>
      <SpanButton
        value={current.span}
        chosen={current.from === 'setting'}
        fallback={{ span: fallback.span, label: fallback.from === 'app' ? 'as the mini app recommends' : 'one cell' }}
        onPick={(span) => setAppSpan(app.projectId, app.appId, span)}
        testId="external-app-span"
        title="Panel size in grid cells"
      />
    </div>
  )
}

function SecretsLine({ app }: { app: ExternalCatalogApp }) {
  const [open, setOpen] = useState(false)
  const count = app.info.secrets?.length ?? 0
  if (count === 0) return null
  const missing = missingSecrets(app)
  return (
    <div className="mt-1.5">
      <Disclosure
        open={open}
        onToggle={() => setOpen((v) => !v)}
        data-testid="external-app-secrets-toggle"
      >
        {missing ? <span className="text-ink">Secrets · {missing} of {count} missing</span> : `Secrets · ${count} set`}
      </Disclosure>
      <Fold open={open}>
        <MiniappSecrets app={app} />
      </Fold>
    </div>
  )
}
