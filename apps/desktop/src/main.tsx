import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { errorMessage, sentenceStart, storeWorkWords } from '@cc/protocol/client'
import { App, Button, busyHere, confirmKeyAction, formatBytes, formatDuration, giveFocusBack, prepareFirstPaint, pressesItself, useStore } from '@cc/ui'
import {
  autoRestart,
  buildBar,
  createTauriPlatform,
  firstScreenShown,
  focusWindow,
  hostBuild,
  keepRunningThenQuit,
  listenForQuit,
  onHostStatus,
  quitAndStopAgents,
  quitApp,
  restartHost,
  restartKeeper,
  restartPlan,
  type ShellHostBuild,
  type StoreWork,
  type TauriPlatform,
  watchHostBuild,
} from '@cc/platform/tauri'
import { BuildBarView, RestartKeeperDialog } from './build-bar.js'
import { QuitDialog } from './quit-dialog.js'
import '../../../packages/ui/src/styles/index.css'

const steps = { code: performance.now(), address: 0, fonts: 0, connected: 0, lists: 0 }

const firstPaint = prepareFirstPaint().finally(() => (steps.fonts = performance.now()))

const root = createRoot(document.getElementById('root')!)

const setQuitAsker = listenForQuit()

boot()

function boot() {
  root.render(<Starting />)
  createTauriPlatform({ onStoreWork: (work) => root.render(<Starting work={work} />) })
    .then(async (platform) => {
      steps.address = performance.now()
      noteWhenConnected(platform)
      await firstPaint
      root.render(<DesktopRoot platform={platform} />)
      await registerGlobalShortcut()
    })
    .catch((err: Error) => root.render(<StartupFailure message={err.message} onRetry={retry} />))
}

function noteWhenConnected(platform: TauriPlatform) {
  const stop = platform.events.onConnectionChange((state) => {
    if (state !== 'connected') return
    steps.connected = performance.now()
    stop()
  })
  const stopLists = useStore.subscribe((s) => {
    if (!s.workspaceReady) return
    steps.lists = performance.now()
    stopLists()
  })
}

function retry() {
  root.render(<Starting />)
  void restartHost()
    .catch(() => false)
    .then(boot)
}

function DesktopRoot({ platform }: { platform: TauriPlatform }) {
  const [askQuit, setAskQuit] = useState(false)
  const [strays, setStrays] = useState<{ pid: number; command: string; cwd: string }[]>([])
  const [straysError, setStraysError] = useState<string | null>(null)
  const [alsoStop, setAlsoStop] = useState(false)
  const [background, setBackground] = useState<boolean | null>(null)
  const [servesHost, setServesHost] = useState(platform.capabilities.servesHost)
  const [quitError, setQuitError] = useState<string | null>(null)
  const running = useStore(busyHere)
  const screenStands = useStore((s) => s.workspaceReady)
  useEffect(() => {
    if (screenStands) void firstScreenShown(steps)
  }, [screenStands])
  const [leaving, setLeaving] = useState(false)
  const leavingRef = useRef(false)
  const quit = useCallback(
    async (stopAgents = false) => {
      if (leavingRef.current) return
      if (alsoStop && strays.length > 0) {
        await platform.processes.stop({ pids: strays.map((s) => s.pid) }).catch(() => {})
      }
      if (stopAgents) {
        await quitAndStopAgents().catch((e: Error) => setQuitError(e.message))
        return
      }
      await quitApp().catch((e: Error) => setQuitError(e.message))
    },
    [alsoStop, strays, platform],
  )

  const keepRunning = useCallback(async () => {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    setQuitError(null)
    try {
      await keepRunningThenQuit({
        background: platform.background,
        stopStrays: async () => {
          if (alsoStop && strays.length > 0) await platform.processes.stop({ pids: strays.map((s) => s.pid) })
        },
        quit: quitApp,
      })
    } catch (e) {
      leavingRef.current = false
      setLeaving(false)
      setQuitError(errorMessage(e))
    }
  }, [alsoStop, strays, platform])

  useEffect(() => {
    setQuitAsker(() => {
      setAskQuit(true)
      setAlsoStop(false)
      setQuitError(null)
      setBackground(null)
      void platform.background
        ?.get()
        .then(setBackground)
        .catch(() => setBackground(null))
      setStraysError(null)
      void platform.processes
        .strays()
        .then(setStrays)
        .catch((e: Error) => {
          setStrays([])
          setStraysError(e.message)
        })
      void focusWindow()
    })
    return () => setQuitAsker(null)
  }, [platform.processes, platform.background])

  const [hostFailure, setHostFailure] = useState<string | null>(null)
  useEffect(
    () =>
      onHostStatus((p) => {
        if (p.state === 'failed') setHostFailure(p.message)
        else if (p.state === 'ready') {
          setHostFailure(null)
          void hostBuild()
            .then((b) => setServesHost(b.mode === 'serve'))
            .catch(() => {})
        }
      }),
    [],
  )
  const [build, setBuild] = useState<ShellHostBuild | null>(null)
  const [askRestart, setAskRestart] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [restartError, setRestartError] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [dismissedShell, setDismissedShell] = useState(false)
  useEffect(
    () =>
      watchHostBuild((b) => {
        setBuild(b)
        if (b.sameBuild && b.keeperSameBuild !== false) {
          setDismissed(false)
          setRestarting(false)
        }
      }),
    [],
  )
  const bar = build ? buildBar({ build, dismissed, dismissedShell }) : ({ kind: 'none' } as const)
  const plan = restartPlan(build ?? {})
  const startRestart = useCallback(() => {
    setRestartError(null)
    setRestarting(true)
    void restartKeeper().catch((e: Error) => {
      setRestarting(false)
      setRestartError(e.message)
    })
  }, [])
  const autoApply = useStore((s) => s.update?.autoApply ?? false)
  const autoTried = useRef(false)
  useEffect(() => {
    if (!build || build.mode !== 'keeper' || !autoRestart({ build, autoApply, tried: autoTried.current, dismissed })) return
    autoTried.current = true
    startRestart()
  }, [build, autoApply, dismissed, startRestart])

  const dialogRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!askQuit) return
    const before = document.activeElement as HTMLElement | null
    dialogRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const box = dialogRef.current
        if (!box) return
        const stops = [...box.querySelectorAll<HTMLElement>('button, input')].filter((x) => !x.hasAttribute('disabled'))
        if (stops.length === 0) return
        const at = stops.indexOf(document.activeElement as HTMLElement)
        e.preventDefault()
        e.stopPropagation()
        const next = at < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length
        stops[next]!.focus()
        return
      }
      const onButton = pressesItself(e.target)
      const action = confirmKeyAction({ key: e.key, isComposing: e.isComposing, keyCode: e.keyCode, onButton })
      if (e.key === 'Enter' || e.key === 'Escape') e.stopPropagation()
      if (action === 'cancel') setAskQuit(false)
      else if (action === 'confirm') void quit()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before && document.contains(before)) giveFocusBack(before)
    }
  }, [askQuit, quit])
  const buildBarNode =
    build && bar.kind !== 'none' ? (
      <BuildBarView
        build={build}
        bar={bar}
        error={restartError}
        restarting={restarting}
        onRestart={() => {
          setRestartError(null)
          if (plan.confirm) setAskRestart(true)
          else startRestart()
        }}
        onDismiss={() => (bar.kind === 'shell' ? setDismissedShell(true) : setDismissed(true))}
      />
    ) : null
  return (
    <>
      <App platform={platform} banner={buildBarNode} />
      {hostFailure !== null && (
        <div className="fixed inset-0 z-40 bg-surface-floor/95" data-testid="host-failed">
          <StartupFailure
            message={hostFailure}
            title="The agent host stopped"
            onRetry={() => {
              setHostFailure(null)
              void restartHost().catch(() => false)
            }}
          />
        </div>
      )}
      {askRestart && (
        <RestartKeeperDialog
          loses={plan.loses}
          onCancel={() => setAskRestart(false)}
          onConfirm={() => {
            setAskRestart(false)
            startRestart()
          }}
        />
      )}
      {askQuit && (
        <QuitDialog
          background={background}
          serve={servesHost}
          strays={strays}
          straysError={straysError}
          alsoStop={alsoStop}
          error={quitError}
          running={running}
          busy={leaving}
          dialogRef={dialogRef}
          onAlsoStop={setAlsoStop}
          onCancel={() => setAskQuit(false)}
          onKeepRunning={() => void keepRunning()}
          onQuit={(completely) => void quit(completely)}
        />
      )}
    </>
  )
}

function Starting({ work = null }: { work?: StoreWork | null }) {
  const [now, setNow] = useState(Date.now)
  const working = work !== null
  useEffect(() => {
    if (!working) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [working])
  const shown = work && now - work.since >= 1000 ? work : null
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-2 bg-surface-floor" data-testid="starting">
      {shown ? (
        <>
          <p className="text-md text-ink-muted">
            {sentenceStart(storeWorkWords(shown, "Centralu's"))} ({formatBytes(shown.bytes)})…
          </p>
          <p className="text-xs text-ink-faint">
            This can take a few minutes. Centralu opens when it is done ({formatDuration(now - shown.since, { coarse: true })} so far).
          </p>
        </>
      ) : (
        <>
          <p className="text-md text-ink-muted">Starting the agent host…</p>
          <p className="text-xs text-ink-faint">On first run, your system may ask for folder access.</p>
        </>
      )}
    </div>
  )
}

function StartupFailure({
  message,
  onRetry,
  title = 'Could not start the agent host',
}: {
  message: string
  onRetry: () => void
  title?: string
}) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 bg-surface-floor px-8 text-center">
      <p className="text-md text-ink">{title}</p>
      <p className="max-w-md whitespace-pre-line font-mono text-xs leading-body text-ink-muted">{message}</p>
      <p className="max-w-md text-xs leading-body text-ink-faint">
        If restarting hits the same problem, check <span className="font-mono">~/.centralu/host.log</span>.
      </p>
      <Button variant="primary" className="mt-1" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}

async function registerGlobalShortcut() {
  try {
    const { register, isRegistered } = await import('@tauri-apps/plugin-global-shortcut')
    const accelerator = 'CommandOrControl+Shift+A'
    if (await isRegistered(accelerator)) return
    await register(accelerator, async (event) => {
      if (event.state !== 'Pressed') return
      await focusWindow()
      window.dispatchEvent(new CustomEvent('cc:next-waiting'))
    })
  } catch (e) {
    console.warn('Could not register the global shortcut', e)
  }
}
