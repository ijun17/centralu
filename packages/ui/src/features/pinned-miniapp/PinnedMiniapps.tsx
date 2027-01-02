import { TrustProjectButton } from '../project/TrustCard.jsx'
import { appKeyOf } from '@cc/core'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { gridScreenAppKeys, projectScreenAppKeys, registerPinnedFrame, returnsToPanel, useStore, type PinnedView } from '../../store/store.js'
import { type ExternalCatalogApp, useExternalApp, viewMustClose } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { MiniappFrame, type MiniappFrameHandle, type MiniappFrameMessage } from '../miniapp-frame/MiniappFrame.jsx'
import { Button } from '../../components/Button.jsx'
import { MiniappIcon } from '../../components/MiniappIcon.jsx'
import { CloseIcon } from '../../components/icons.jsx'
import { RunsPanel } from './RunsPanel.jsx'
import { MessageAsk } from './MessageAsk.jsx'
import { useMessageAsk } from './useMessageAsk.js'
import { UpdatedCue } from './UpdatedCue.jsx'
import { SecretsPanel, missingSecrets } from './MiniappSecrets.jsx'
import { VersionsPanel } from '../miniapp-share/VersionsPanel.jsx'
import { registerSlottedView } from './slots.js'
import { registerShieldHost } from './dragShield.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

type Mode = 'full' | 'slot' | 'hidden'

const OUT_OF_SIGHT = 'absolute inset-y-0 -left-[200vw] flex w-full min-h-0 min-w-0 flex-col'

export function PinnedMiniapps() {
  const pinned = useStore((s) => s.pinnedViews)
  const showing = useStore((s) => s.view === 'app')
  const focusedKey = useStore((s) => (s.focusedApp ? appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) : null))
  const slotted = useStore((s) => [...projectScreenAppKeys(s), ...gridScreenAppKeys(s)].join('\n'))
  const slots = new Set(slotted ? slotted.split('\n') : [])
  const modeOf = (key: string): Mode => (showing ? (key === focusedKey ? 'full' : 'hidden') : slots.has(key) ? 'slot' : 'hidden')
  return (
    <div className={showing ? 'flex min-h-0 min-w-0 flex-1' : 'contents'} data-testid="pinned-apps">
      {pinned.map((pv) => (
        <PinnedMiniappView key={pv.key} pv={pv} mode={modeOf(pv.key)} />
      ))}
    </div>
  )
}

function PinnedMiniappView({ pv, mode }: { pv: PinnedView; mode: Mode }) {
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
  const app = useExternalApp(pv.projectId, pv.appId)
  const frame = useRef<MiniappFrameHandle>(null)
  const start = useStore((s) => s.startPinnedView)
  const release = useStore((s) => s.releasePinnedView)
  const close = useStore((s) => s.closeApp)
  const setToast = useStore((s) => s.setToast)
  const scope = useStore((s) => projectLabelOf(s.projects, pv.projectId))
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
    await stop({ key: pv.key, appId: pv.appId, projectId: pv.projectId })
  }
  const busy = app?.info.status === 'running' ? (app.info.busy ?? null) : null

  return (
    <mini-app
      ref={section}
      role="region"
      name={app?.title ?? pv.appId}
      project={scope}
      state={app?.info.status}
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
        <header className="flex h-header shrink-0 items-center border-b border-line px-3">
          <span className="flex min-w-0 flex-1 items-center">
            <span className="flex min-w-0 items-center gap-2 overflow-hidden">
              <span className="shrink-0 text-ink-muted">
                <MiniappIcon miniapp={app?.info} />
              </span>
              <NameAndNote>
                <span className="text-md font-medium tracking-tight text-ink" data-testid="pinned-title">
                  {app?.title ?? pv.appId}
                </span>
                <span className="text-xs text-ink-faint">{scope}</span>
              </NameAndNote>
              <span className="flex min-w-0 shrink-[9999] items-center gap-2">
                <NameAndNote>
                  {app?.status.label && (
                    <span className="text-2xs text-ink-faint" data-testid="pinned-status">
                      {app.status.label}
                    </span>
                  )}
                  {busy && (
                    <span className="text-2xs text-ink-faint" data-testid="pinned-busy" title={`Running: ${busy}`}>
                      Running: {busy}
                    </span>
                  )}
                </NameAndNote>
              </span>
              {pv.phase === 'open' && pv.updatedAt && <UpdatedCue key={pv.updatedAt} at={pv.updatedAt} testId="pinned-updated" />}
            </span>
            <span className="flex min-w-0 max-w-full shrink-0 grow items-center gap-2 overflow-x-clip px-2">
              {busy && (
                <Button variant="ghost" size="sm" className="shrink-0"
                  onClick={() => void onStop()}
                  title="The mini app keeps itself running for this work. Stop it and close this view; it starts again the next time something needs it"
                  data-testid="pinned-stop"
                >
                  Stop
                </Button>
              )}
              {pv.phase === 'open' && pv.stale && (
                <Button variant="ghost" size="sm" className="min-w-0"
                  onClick={() => void reload(pv.key)}
                  title="The mini app now runs new code. It changed several times in a row, so this view was not reopened on its own"
                  data-testid="pinned-stale"
                >
                  <span className="block truncate">Changed · Reload</span>
                </Button>
              )}
              <Button variant="ghost" size="sm" className="ml-auto shrink-0"
                aria-pressed={runsOpen}
                onClick={() => setRunsOpen((v) => !v)}
                data-testid="pinned-runs-toggle"
                title="Recent runs of this mini app — who called which tool, and how it ended"
              >
                Runs
              </Button>
              {!!app?.info.secrets?.length && (
                <Button variant="ghost" size="sm" className="min-w-0"
                  aria-pressed={secretsOpen}
                  onClick={() => setSecretsOpen((v) => !v)}
                  data-testid="pinned-secrets-toggle"
                  title="The secrets this mini app declares — which are set, and a place to set them"
                >
                  <span className={`block truncate ${missing ? 'text-ink' : ''}`}>{missing ? `Secrets · ${missing} missing` : 'Secrets'}</span>
                </Button>
              )}
              {app && (
                <Button variant="ghost" size="sm" className="shrink-0"
                  aria-pressed={versionsOpen}
                  onClick={() => setVersionsOpen((v) => !v)}
                  data-testid="pinned-versions-toggle"
                  title={app.projectId ? 'Commits that touched this mini app (git keeps its versions)' : 'Earlier versions of this mini app, and a way back to them'}
                >
                  Versions
                </Button>
              )}
            </span>
          </span>
          <IconButton label={toPanel ? `Back to ${scope}, where ${app?.title ?? pv.appId} stays in its panel` : `Close ${app?.title ?? pv.appId}`} onClick={() => void onClose()} testId="pinned-close" align="right">
            <CloseIcon />
          </IconButton>
        </header>
      )}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col p-2">
          <Body app={app} pv={pv} held={mode === 'hidden'} frame={frame} onRestart={() => void onRestart()} onMessage={onMessage} />
          {ask && <MessageAsk appTitle={app?.title ?? pv.appId} projectId={pv.projectId} ask={ask} onAnswer={(id) => void answer(id)} />}
        </div>
        {visible && runsOpen && <RunsPanel appId={pv.appId} projectId={pv.projectId} />}
        {visible && secretsOpen && app && <SecretsPanel app={app} />}
        {visible && versionsOpen && app && <VersionsPanel app={app} />}
      </div>
      {mode === 'slot' && <div ref={shieldHost} className="contents" data-testid="app-drag-shield-host" />}
    </mini-app>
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
  frame: React.RefObject<MiniappFrameHandle | null>
  onRestart: () => void
  onMessage: (m: MiniappFrameMessage) => Promise<boolean>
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
              <p className="text-ink">{app?.info.status === 'failed' ? 'This mini app stopped after failing repeatedly.' : 'This mini app stopped.'}</p>
              {app?.status.reason && (
                <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-muted" data-testid="pinned-reason">
                  {app.status.reason}
                </p>
              )}
            </div>
            <RestartButton onClick={onRestart} />
          </div>
        )}
        <MiniappFrame
          ref={frame}
          fill
          appId={pv.appId}
          projectId={pv.projectId}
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
      <Notice testId="pinned-no-screen" title="This mini app has no screen.">
        {app.info.description ?? 'Its manifest names no home tool, so there is nothing to show here.'}
      </Notice>
    )
  }
  if (app.info.status === 'untrusted') {
    return (
      <Notice testId="pinned-untrusted" title={app.status.reason ?? ''}>
        Trusting lets this project&apos;s mini apps run and its settings apply.
        {app.projectId && (
          <TrustProjectButton projectId={app.projectId} testId="pinned-trust" className="mt-3 block" />
        )}
      </Notice>
    )
  }
  if (app.info.status === 'failed') {
    return (
      <Notice testId="pinned-failed" title="This mini app stopped after failing repeatedly.">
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
      <Notice testId="pinned-open-failed" title="This mini app's screen could not be opened.">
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

function Notice({ testId, title, children }: { testId: string; title: string | null; children?: ReactNode }) {
  return (
    <div className="m-auto max-w-md px-6 py-10 text-center" data-testid={testId}>
      <p className="text-md text-ink">{title}</p>
      {children && <div className="mt-2 flex flex-col items-center text-sm leading-body text-ink-muted">{children}</div>}
    </div>
  )
}
