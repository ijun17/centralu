import { TrustProjectButton } from '../project/TrustCard.jsx'
import { appKeyOf } from '@cc/core'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { gridScreenAppKeys, projectScreenAppKeys, registerPinnedFrame, returnsToPanel, useStore, type PinnedView } from '../../store/store.js'
import { type ExternalCatalogApp, useExternalApp, viewMustClose } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { AppFrame, type AppFrameHandle, type AppFrameMessage } from '../app-frame/AppFrame.jsx'
import { Button } from '../../components/Button.jsx'
import { AppIcon, CloseIcon } from '../../components/icons.jsx'
import { RunsPanel } from './RunsPanel.jsx'
import { MessageAsk } from './MessageAsk.jsx'
import { useMessageAsk } from './useMessageAsk.js'
import { UpdatedCue } from './UpdatedCue.jsx'
import { SecretsPanel, missingSecrets } from './AppSecrets.jsx'
import { VersionsPanel } from '../app-share/VersionsPanel.jsx'
import { registerSlottedView } from './slots.js'
import { registerShieldHost } from './dragShield.jsx'

type Mode = 'full' | 'slot' | 'hidden'

const OUT_OF_SIGHT = 'absolute inset-y-0 -left-[200vw] flex w-full min-h-0 min-w-0 flex-col'

export function PinnedApps() {
  const pinned = useStore((s) => s.pinnedViews)
  const showing = useStore((s) => s.view === 'app')
  const focusedKey = useStore((s) => (s.focusedApp ? appKeyOf(s.focusedApp.projectId, s.focusedApp.appId, s.focusedApp.machine) : null))
  const slotted = useStore((s) => [...projectScreenAppKeys(s), ...gridScreenAppKeys(s)].join('\n'))
  const slots = new Set(slotted ? slotted.split('\n') : [])
  const modeOf = (key: string): Mode => (showing ? (key === focusedKey ? 'full' : 'hidden') : slots.has(key) ? 'slot' : 'hidden')
  return (
    <div className={showing ? 'flex min-h-0 min-w-0 flex-1' : 'contents'} data-testid="pinned-apps">
      {pinned.map((pv) => (
        <PinnedAppView key={pv.key} pv={pv} mode={modeOf(pv.key)} />
      ))}
    </div>
  )
}

function PinnedAppView({ pv, mode }: { pv: PinnedView; mode: Mode }) {
  const visible = mode === 'full'
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = section.current
    if (mode !== 'slot' || !el) return
    return registerSlottedView(pv.key, el)
  }, [mode, pv.key])
  const shieldHost = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = shieldHost.current
    if (mode !== 'slot' || !el) return
    return registerShieldHost(pv.key, el)
  }, [mode, pv.key])
  useLayoutEffect(() => {
    const el = section.current
    if (mode !== 'hidden' || !el) return
    const held = document.activeElement
    if (!(held instanceof HTMLElement) || !el.contains(held)) return
    held.blur()
    window.focus()
  }, [mode])
  const app = useExternalApp(pv.projectId, pv.appId, pv.machine)
  const frame = useRef<AppFrameHandle>(null)
  const start = useStore((s) => s.startPinnedView)
  const release = useStore((s) => s.releasePinnedView)
  const close = useStore((s) => s.closeApp)
  const setToast = useStore((s) => s.setToast)
  const scope = useStore((s) => (pv.projectId ? projectLabelOf(s.projects, pv.projectId) : 'Other apps'))
  const [runsOpen, setRunsOpen] = useState(false)
  const [secretsOpen, setSecretsOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const missing = missingSecrets(app)
  const sendViewMessage = useStore((s) => s.sendViewMessage)
  const { ask, onMessage, take, settle: settleAsk } = useMessageAsk()
  const answer = async (sessionId: string | null) => {
    if (!sessionId) return void settleAsk(false)
    const a = take()
    if (!a) return
    const sent = pv.instanceId ? await sendViewMessage(sessionId, pv.instanceId, a.text) : false
    if (sent) setToast(`Sent to ${useStore.getState().sessions[sessionId]?.name ?? 'the session'}`)
    a.resolve(sent)
  }
  useEffect(() => {
    if (pv.phase !== 'open') settleAsk(false)
  }, [pv.phase, settleAsk])

  useEffect(() => {
    if (pv.phase !== 'open' || !pv.instanceId) return
    return registerPinnedFrame(pv.key, { teardown: () => frame.current?.teardown() ?? Promise.resolve('not-connected') })
  }, [pv.phase, pv.instanceId, pv.key])
  const reload = useStore((s) => s.reloadPinnedView)

  const canOpen = !!app && !!app.info.home && app.status.runnable
  useEffect(() => {
    if (canOpen && pv.phase === 'idle') void start(pv.key)
  }, [canOpen, pv.phase, pv.key, start])

  const blocked = !!app && viewMustClose(app.info)
  useEffect(() => {
    if (!blocked || pv.phase !== 'open') return
    let alive = true
    void (async () => {
      await frame.current?.teardown()
      if (alive) release(pv.key)
    })()
    return () => {
      alive = false
    }
  }, [blocked, pv.phase, pv.key, release])

  const seen = useRef(false)
  if (app) seen.current = true
  const gone = seen.current && !app
  useEffect(() => {
    if (!gone) return
    void (async () => {
      await frame.current?.teardown()
      close(pv.key)
      setToast(`${pv.appId} is no longer available — its folder or project was removed`)
    })()
  }, [gone, pv.key, pv.appId, close, setToast])

  const toPanel = useStore((s) => returnsToPanel(s, pv.key))
  const leave = useStore((s) => s.leavePinnedView)
  const onClose = async () => {
    if (leave(pv.key)) return
    await frame.current?.teardown()
    close(pv.key)
  }
  const restart = useStore((s) => s.restartApp)
  const onRestart = async () => {
    await frame.current?.teardown()
    await restart(pv.key)
  }
  const stop = useStore((s) => s.stopApp)
  const onStop = async () => {
    await frame.current?.teardown()
    await stop({ key: pv.key, appId: pv.appId, projectId: pv.projectId, machine: pv.machine })
  }
  const busy = app?.info.status === 'running' ? (app.info.busy ?? null) : null

  return (
    <section
      ref={section}
      className={
        mode === 'full'
          ? 'flex min-h-0 min-w-0 flex-1 flex-col'
          : mode === 'slot'
            ?
              'absolute flex min-h-0 min-w-0 flex-col overflow-hidden rounded-b-[calc(var(--radius-lg)-1px)] bg-surface-floor'
            : OUT_OF_SIGHT
      }
      inert={mode === 'hidden'}
      data-testid={`pinned-app-${pv.key}`}
      data-phase={pv.phase}
      data-mode={mode}
      aria-label={app?.title ?? pv.appId}
    >
      {visible && (
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
          <span className="text-ink-muted">
            <AppIcon />
          </span>
          <span className="truncate text-md font-medium tracking-tight text-ink" data-testid="pinned-title">
            {app?.title ?? pv.appId}
          </span>
          <span className="truncate text-xs text-ink-faint">{scope}</span>
          {app && (
            <span className="readout shrink-0 text-2xs text-ink-faint" data-testid="pinned-status">
              {app.status.label}
            </span>
          )}
          {busy && (
            <>
              <span className="min-w-0 truncate text-2xs text-ink-faint" data-testid="pinned-busy" title={`Running: ${busy}`}>
                Running: {busy}
              </span>
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-muted transition-colors hover:bg-surface-hover/50 hover:text-ink"
                onClick={() => void onStop()}
                title="The app keeps itself running for this work while nothing is open. Stop it and close this view; it starts again the next time something needs it"
                data-testid="pinned-stop"
              >
                Stop
              </button>
            </>
          )}
          {pv.phase === 'open' && pv.updatedAt && <UpdatedCue key={pv.updatedAt} at={pv.updatedAt} testId="pinned-updated" />}
          {pv.phase === 'open' && pv.stale && (
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-muted transition-colors hover:bg-surface-hover/50 hover:text-ink"
              onClick={() => void reload(pv.key)}
              title="The app now runs new code. It changed several times in a row, so this view was not reopened on its own"
              data-testid="pinned-stale"
            >
              Changed · Reload
            </button>
          )}
          <button
            type="button"
            className={`ml-auto rounded-md px-2 py-0.5 text-xs transition-colors ${
              runsOpen ? 'bg-surface-hover text-ink' : 'text-ink-faint hover:bg-surface-hover/50 hover:text-ink'
            }`}
            aria-pressed={runsOpen}
            onClick={() => setRunsOpen((v) => !v)}
            data-testid="pinned-runs-toggle"
            title="Recent runs of this app — who called which tool, and how it ended"
          >
            Runs
          </button>
          {!!app?.info.secrets?.length && (
            <button
              type="button"
              className={`rounded-md px-2 py-0.5 text-xs transition-colors ${
                secretsOpen ? 'bg-surface-hover text-ink' : `${missing ? 'text-ink' : 'text-ink-faint'} hover:bg-surface-hover/50 hover:text-ink`
              }`}
              aria-pressed={secretsOpen}
              onClick={() => setSecretsOpen((v) => !v)}
              data-testid="pinned-secrets-toggle"
              title="The secrets this app declares — which are set, and a place to set them"
            >
              {missing ? `Secrets · ${missing} missing` : 'Secrets'}
            </button>
          )}
          {app && (
            <button
              type="button"
              className={`rounded-md px-2 py-0.5 text-xs transition-colors ${
                versionsOpen ? 'bg-surface-hover text-ink' : 'text-ink-faint hover:bg-surface-hover/50 hover:text-ink'
              }`}
              aria-pressed={versionsOpen}
              onClick={() => setVersionsOpen((v) => !v)}
              data-testid="pinned-versions-toggle"
              title={app.projectId ? 'Commits that touched this app (git keeps its versions)' : 'Earlier versions of this app, and a way back to them'}
            >
              Versions
            </button>
          )}
          <button
            type="button"
            className="flex items-center justify-center rounded-md p-1 text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink"
            aria-label={toPanel ? `Back to ${scope}, where ${app?.title ?? pv.appId} stays in its panel` : `Close ${app?.title ?? pv.appId}`}
            onClick={() => void onClose()}
            data-testid="pinned-close"
          >
            <CloseIcon />
          </button>
        </header>
      )}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col p-2">
          <Body app={app} pv={pv} held={mode === 'hidden'} frame={frame} onRestart={() => void onRestart()} onMessage={onMessage} />
          {ask && <MessageAsk appTitle={app?.title ?? pv.appId} projectId={pv.projectId} ask={ask} onAnswer={(id) => void answer(id)} />}
        </div>
        {visible && runsOpen && <RunsPanel appId={pv.appId} projectId={pv.projectId} machine={pv.machine} />}
        {visible && secretsOpen && app && <SecretsPanel app={app} />}
        {visible && versionsOpen && app && <VersionsPanel app={app} />}
      </div>
      {mode === 'slot' && <div ref={shieldHost} className="contents" data-testid="app-drag-shield-host" />}
    </section>
  )
}

function Body({
  app,
  pv,
  held,
  frame,
  onRestart,
  onMessage,
}: {
  app: ExternalCatalogApp | undefined
  pv: PinnedView
  held: boolean
  frame: React.RefObject<AppFrameHandle | null>
  onRestart: () => void
  onMessage: (m: AppFrameMessage) => Promise<boolean>
}) {
  const connection = useStore((s) => s.connection)
  const title = app?.title ?? pv.appId
  if (pv.phase === 'open' && pv.instanceId) {
    const down = app?.info.status === 'crashed' || app?.info.status === 'failed'
    return (
      <>
        {down && (
          <div
            className="mb-2 flex items-start gap-3 rounded-md border border-line bg-surface-raised px-3 py-2 text-sm"
            role="alert"
            data-testid="pinned-crashed"
          >
            <div className="min-w-0 flex-1">
              <p className="text-ink">{app?.info.status === 'failed' ? 'This app stopped after failing repeatedly.' : 'This app stopped.'}</p>
              {app?.status.reason && (
                <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-muted" data-testid="pinned-reason">
                  {app.status.reason}
                </p>
              )}
            </div>
            <RestartButton onClick={onRestart} />
          </div>
        )}
        <AppFrame
          ref={frame}
          fill
          appId={pv.appId}
          projectId={pv.projectId}
          machine={pv.machine}
          instanceId={pv.instanceId}
          toolInput={pv.toolInput}
          toolResult={pv.toolResult}
          held={held}
          onMessage={onMessage}
          loading={<Skeleton label={`Opening ${title}…`} />}
          className="flex min-h-0 flex-1 flex-col"
        />
      </>
    )
  }
  if (!app) return null
  if (!app.info.home) {
    return (
      <Notice testId="pinned-no-screen" title="This app has no screen.">
        {app.info.description ?? 'Its manifest names no home tool, so there is nothing to show here.'}
      </Notice>
    )
  }
  if (app.info.status === 'untrusted') {
    return (
      <Notice testId="pinned-untrusted" title={app.status.reason ?? ''}>
        Trusting lets this project&apos;s apps run and its settings apply.
        {app.projectId && (
          <TrustProjectButton projectId={app.projectId} testId="pinned-trust" className="mt-3 block" />
        )}
      </Notice>
    )
  }
  if (app.info.status === 'failed') {
    return (
      <Notice testId="pinned-failed" title="This app stopped after failing repeatedly.">
        <span className="whitespace-pre-wrap break-words" data-testid="pinned-reason">
          {app.status.reason}
        </span>
        <RestartButton onClick={onRestart} className="mt-3" />
      </Notice>
    )
  }
  if (!app.status.runnable) {
    return (
      <Notice testId="pinned-blocked" title={app.status.label}>
        <span className="whitespace-pre-wrap break-words" data-testid="pinned-reason">
          {app.status.reason}
        </span>
      </Notice>
    )
  }
  if (pv.phase === 'failed') {
    return (
      <Notice testId="pinned-open-failed" title="This app's screen could not be opened.">
        <span className="whitespace-pre-wrap break-words" data-testid="pinned-reason">
          {pv.error}
        </span>
        <RestartButton onClick={onRestart} className="mt-3" />
      </Notice>
    )
  }
  const label =
    pv.phase === 'opening' && connection !== 'connected' ? 'Reconnecting…' : pv.phase === 'restarting' ? `Restarting ${title}…` : app.info.status === 'running' ? `Opening ${title}…` : `Starting ${title}…`
  return <Skeleton label={label} />
}

function RestartButton({ onClick, className = '' }: { onClick: () => void; className?: string }) {
  return (
    <Button variant="primary" onRaised className={`shrink-0 ${className}`} onClick={onClick} data-testid="pinned-restart">
      Restart
    </Button>
  )
}

function Skeleton({ label }: { label: string }) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 rounded-md border border-line bg-surface-raised p-4"
      role="status"
      aria-live="polite"
      data-testid="pinned-skeleton"
    >
      <p className="text-sm text-ink-muted" data-testid="pinned-skeleton-label">
        {label}
      </p>
      <div className="h-3 w-1/3 animate-pulse rounded-md bg-surface-hover/60" />
      <div className="h-24 animate-pulse rounded-md bg-surface-hover/40" />
      <div className="h-3 w-2/3 animate-pulse rounded-md bg-surface-hover/40" />
      <div className="h-3 w-1/2 animate-pulse rounded-md bg-surface-hover/40" />
    </div>
  )
}

function Notice({ testId, title, children }: { testId: string; title: string; children?: ReactNode }) {
  return (
    <div className="m-auto max-w-md px-6 py-10 text-center" data-testid={testId}>
      <p className="text-md text-ink">{title}</p>
      {children && <div className="mt-2 flex flex-col items-center text-sm leading-body text-ink-muted">{children}</div>}
    </div>
  )
}
