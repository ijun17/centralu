import { TrustProjectButton } from '../project/TrustCard.jsx'
import { useState } from 'react'
import { appKeyOf, explainGridSpan } from '@cc/core'
import { useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { Button } from '../../components/Button.jsx'
import { useAppCatalog, type ExternalCatalogApp } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { AppSecrets, missingSecrets } from '../pinned-addon/AddonSecrets.jsx'
import { SpanButton } from '../../components/SpanPicker.jsx'
import { RunsHereLine } from './AppSwitchLines.jsx'
import { UsedInLine } from './UsedInLine.jsx'
import { Fold } from '../../components/Fold.jsx'
import { SettingsCard, SettingsEmpty, SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { Disclosure } from '../../components/Disclosure.jsx'

export function AppsPage() {
  const catalog = useAppCatalog()
  const projects = useStore((s) => s.projects)
  return (
    <SettingsPage
      testId="settings-apps"
      title="Add-ons"
      lead="Add-ons found in your projects and your own add-ons folder, and how each one is doing."
    >
      {catalog.external.length === 0 && (
        <SettingsCard>
          <SettingsEmpty testId="settings-apps-empty">No add-ons yet.</SettingsEmpty>
        </SettingsCard>
      )}
      {catalog.external.length > 0 && (
        <div className="space-y-6" data-testid="settings-external-apps">
          {Object.entries(catalog.byProject).map(([pid, apps]) => (
            <SettingsGroup key={pid} title={projectLabelOf(projects, pid)}>
              <ul className="divide-y divide-line">
                {apps.map((a) => (
                  <ExternalAppRow key={a.key} app={a} />
                ))}
              </ul>
            </SettingsGroup>
          ))}
          {catalog.user.length > 0 && (
            <SettingsGroup title="Other add-ons">
              <ul className="divide-y divide-line">
                {catalog.user.map((a) => (
                  <ExternalAppRow key={a.key} app={a} />
                ))}
              </ul>
            </SettingsGroup>
          )}
          {Object.entries(catalog.byMachine).map(([machine, apps]) => (
            <MachineAppsGroup key={machine} machine={machine} apps={apps} />
          ))}
        </div>
      )}
    </SettingsPage>
  )
}

function MachineAppsGroup({ machine, apps }: { machine: string; apps: ExternalCatalogApp[] }) {
  const name = useMachineName(machine)
  return (
    <SettingsGroup testId={`settings-machine-apps-${machine}`} title={`${name}’s add-ons`}>
      <ul className="divide-y divide-line">
        {apps.map((a) => (
          <ExternalAppRow key={a.key} app={a} />
        ))}
      </ul>
    </SettingsGroup>
  )
}

function ExternalAppRow({ app }: { app: ExternalCatalogApp }) {
  const { status } = app
  const stopApp = useStore((s) => s.stopApp)
  const busy = app.info.status === 'running' ? (app.info.busy ?? null) : null
  const removeUserApp = useStore((s) => s.removeUserApp)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const machineName = useMachineName(app.projectId === null ? app.info.machine : null)
  const [reason, setReason] = useState(status.reason)
  if (status.reason !== null && status.reason !== reason) setReason(status.reason)
  return (
    <li className="px-4 py-3" data-testid={`external-app-${app.key}`} data-status={app.info.status}>
      <div className="flex items-center gap-2 text-sm text-ink">
        <span className="truncate">{app.title}</span>
        <span className="readout text-2xs text-ink-faint">{app.appId}</span>
        <span
          key={status.label}
          className={`readout cc-setup-swap ml-auto shrink-0 text-2xs ${status.tone === 'alert' ? 'text-ink' : 'text-ink-faint'}`}
          data-testid="external-app-status"
        >
          {status.label}
        </span>
      </div>
      {busy && (
        <div className="mt-1 flex items-center gap-2 text-xs text-ink-muted" data-testid="external-app-busy">
          <span className="min-w-0 truncate">Running: {busy}</span>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId, machine: app.info.machine ?? null })}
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
      {app.info.status === 'untrusted' && app.projectId && (
        <TrustProjectButton projectId={app.projectId} testId="external-app-trust" className="mt-1.5" />
      )}
      <SecretsLine app={app} />
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 empty:hidden">
        {app.projectId !== null && app.info.root && app.info.usedIn ? <UsedInLine app={{ ...app, projectId: app.projectId }} usedIn={app.info.usedIn} /> : <RunsHereLine app={app} />}
        <GridSpanLine app={app} />
        {app.projectId === null && !confirming && (
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setConfirming(true)} data-testid="external-app-remove">
            Remove…
          </Button>
        )}
      </div>
      {app.projectId === null &&
        (confirming ? (
          <InlineConfirm
            text={
              machineName
                ? `Remove ${app.title} from ${machineName}? Its folder is set aside there, not deleted, and agents there lose its tools. Its run records stay. Add-ons on this computer are not touched.`
                : `Remove ${app.title}? Its folder is set aside, not deleted, and agents lose its tools. Its run records stay.`
            }
            yesLabel="Remove"
            busy={removing}
            onYes={() => {
              setRemoving(true)
              void removeUserApp(app.appId, app.info.machine).then((ok) => {
                if (ok) return
                setRemoving(false)
                setConfirming(false)
              })
            }}
            onNo={() => setConfirming(false)}
            testId="external-app-remove-confirm"
            yesTestId="external-app-remove-yes"
            noTestId="external-app-remove-cancel"
          />
        ) : null)}
    </li>
  )
}

function GridSpanLine({ app }: { app: ExternalCatalogApp }) {
  const setting = useStore((s) => s.appSpans[appKeyOf(app.projectId, app.appId, app.info.machine)])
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
        fallback={{ span: fallback.span, label: fallback.from === 'app' ? 'as the add-on recommends' : 'one cell' }}
        onPick={(span) => setAppSpan(app.projectId, app.appId, span, app.info.machine)}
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
        <AppSecrets app={app} />
      </Fold>
    </div>
  )
}
