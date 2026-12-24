import { useEffect, useState, type ReactNode } from 'react'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider, useCapability, usePlatform } from './PlatformProvider.jsx'
import { useNavShortcut, useShortcut } from './shortcut.js'
import { letterOf, navButtonOf, navKeyOf } from './keys.js'
import { isForeground } from './foreground.js'
import { Gust } from './Gust.jsx'
import { ErrorBoundary } from './ErrorBoundary.jsx'
import { applyTheme, cacheChoice, pickTheme, resolveChoice } from './theme.js'
import { applyTypography, cacheTypography, typographyOf } from './typography.js'
import { canStep, centerFloor, projectScreenOf, screenExists, usableThemeFiles, useStore, useTextZoom } from '../store/store.js'
import { showsIntro } from '../store/screens.js'
import { dialogOpen } from '../store/layers.js'
import { useCounts } from '../store/selectors.js'
import { Sidebar } from '../features/sidebar/Sidebar.jsx'
import { EvidencePanel } from '../features/evidence/EvidencePanel.jsx'
import { Overlay } from '../features/evidence/Overlay.jsx'
import { SessionView } from '../features/session/SessionView.jsx'
import { KeptDraftCard } from '../features/session/KeptDraft.jsx'
import { ReportView } from '../features/reports/ReportView.jsx'
import { GridView } from '../features/grid/GridView.jsx'
import { AssistantView } from '../features/assistant/AssistantView.jsx'
import { PinnedMiniapps } from '../features/pinned-miniapp/PinnedMiniapps.jsx'
import { ProjectView } from '../features/project/ProjectView.jsx'
import { Inbox } from '../features/inbox/Inbox.jsx'
import { Intro } from '../features/onboarding/Intro.jsx'
import { CommandPalette } from '../features/palette/CommandPalette.jsx'
import { UpdateLine } from '../features/settings/UpdateLine.jsx'
import { useAutoApplyUpdate } from '../features/settings/apply-update.js'
import { HostRequestCards } from '../features/host-requests/HostRequestCards.jsx'
import { UsageDonuts } from '../features/usage/UsageDonuts.jsx'
import { DragRegion } from '../components/DragRegion.jsx'
import { IconButton } from '../components/IconButton.jsx'
import { Button } from '../components/Button.jsx'
import { InboxPill } from '../features/inbox/InboxPill.jsx'
import { WindowControls } from './WindowControls.jsx'
import { CloseIcon, GearIcon, SidebarIcon, StepIcon, TOP_BAR_ICON } from '../components/icons.jsx'
import { overToggles, useNarrow } from './useNarrow.js'
import { lazyComponent } from '../components/lazy.jsx'
import { useWindowListeners } from './windowListeners.js'

const Settings = lazyComponent(() => import('../features/settings/Settings.jsx').then((m) => m.Settings))

export function App({
  platform,
  banner,
}: {
  platform: Platform
  banner?: ReactNode
}) {
  const attach = useStore((s) => s.attach)
  const setAppFocused = useStore((s) => s.setAppFocused)

  useEffect(() => {
    void attach(platform)
  }, [platform, attach])

  const themeMode = useStore((s) => s.prefs.themeMode)
  const themeDark = useStore((s) => s.prefs.themeDark)
  const themeLight = useStore((s) => s.prefs.themeLight)
  const themeFiles = useStore((s) => s.themeFiles)
  const lastGoodThemes = useStore((s) => s.lastGoodThemes)
  const connected = useStore((s) => s.connection === 'connected')
  const [prefsArrived, setPrefsArrived] = useState(false)
  if (connected && !prefsArrived) setPrefsArrived(true)
  useEffect(() => {
    if (!prefsArrived) return
    const choice = resolveChoice(
      { ...useStore.getState().prefs, themeMode, themeDark, themeLight },
      usableThemeFiles({ themeFiles, lastGoodThemes }),
    )
    const theme = pickTheme(choice)
    applyTheme(theme)
    cacheChoice(choice)
    void platform.system
      .setWindowAppearance(theme.base, getComputedStyle(document.body).backgroundColor)
      .catch(() => {})
  }, [
    prefsArrived,
    themeMode,
    themeDark,
    themeLight,
    themeFiles,
    lastGoodThemes,
    platform,
  ])

  const bodyFont = useStore((s) => s.prefs.bodyFont)
  const codeFont = useStore((s) => s.prefs.codeFont)
  const lineHeight = useStore((s) => s.prefs.lineHeight)
  const textSize = useStore((s) => s.prefs.textSize)
  useEffect(() => {
    if (!prefsArrived) return
    const typography = typographyOf({ bodyFont, codeFont, lineHeight, textSize })
    applyTypography(typography)
    cacheTypography(typography)
  }, [prefsArrived, bodyFont, codeFont, lineHeight, textSize])

  useWindowListeners(platform)

  useEffect(() => {
    const onFocus = () => setAppFocused(isForeground(true, document.visibilityState))
    const onBlur = () => setAppFocused(false)
    const onVisibility = () => setAppFocused(isForeground(document.hasFocus(), document.visibilityState))
    onVisibility()
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [setAppFocused])

  const settingsOpen = useStore((s) => s.settingsOpen)

  return (
    <PlatformProvider platform={platform}>
      <ErrorBoundary platform={platform}>
        <div className="relative flex h-full flex-col bg-surface-floor text-ink">
          <TopBar />
          {banner}
          <Body />
          <HostRequestCards />
          <CommandPalette />
          <OnceOpened open={settingsOpen}>
            <Settings />
          </OnceOpened>
          <Gust />
          <KeptDraftCard />
          <Toast />
          <GlobalKeys />
          <div aria-hidden className="contents" data-testid="app-edge">
            <span className="pointer-events-none absolute inset-x-0 top-0 border-t border-line" />
            <span className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-line" />
            <span className="pointer-events-none absolute inset-y-0 left-0 border-l border-line" />
            <span className="pointer-events-none absolute inset-y-0 right-0 border-l border-line" />
          </div>
        </div>
      </ErrorBoundary>
    </PlatformProvider>
  )
}

function OnceOpened({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)
  return opened ? children : null
}

function Body() {
  const intro = useStore(showsIntro)
  const view = useStore((s) => s.view)
  const zoom = useTextZoom()
  const projectScreen = useStore(projectScreenOf)
  const ready = useStore((s) => s.workspaceReady)
  const narrow = useNarrow()
  const closeOver = useStore((s) => s.closeOver)
  useEffect(() => {
    if (!narrow) closeOver()
  }, [narrow, closeOver])

  if (!ready) {
    return (
      <div className="relative flex min-h-0 flex-1">
        <Sidebar />
        <div className="relative flex min-h-0 min-w-0 flex-1" data-testid="screen-waiting" />
      </div>
    )
  }

  if (intro) {
    return (
      <div className="relative flex min-h-0 flex-1">
        <Sidebar />
        <div className="cc-fade relative flex min-h-0 min-w-0 flex-1">
          <Intro />
        </div>
      </div>
    )
  }
  const hasEvidenceLane = view !== 'assistant' && view !== 'grid' && view !== 'app' && view !== 'report'

  return (
    <div className="relative flex min-h-0 flex-1 overflow-clip">
      <Sidebar />
      <div className="cc-fade relative flex min-h-0 min-w-0 flex-1" style={{ minWidth: centerFloor(zoom) }}>
        {view === 'assistant' ? (
          <AssistantView />
        ) : view === 'report' ? (
          <ReportView />
        ) : view === 'grid' ? (
          <GridView />
        ) : view === 'app' ? null : projectScreen ? (
          <ProjectView projectId={projectScreen} />
        ) : (
          <SessionView />
        )}
        <PinnedMiniapps />
        <Overlay />
      </div>
      {hasEvidenceLane && <EvidencePanel />}
    </div>
  )
}

const EDGE_PADDING = 16

function TopBar() {
  const counts = useCounts()
  const { system } = usePlatform()
  useEffect(() => void system.setBadge(counts.total), [system, counts.total])
  const autoApplyWaiting = useAutoApplyUpdate()
  const toggleInbox = useStore((s) => s.toggleInbox)

  const controlsInset = useCapability('windowControlsInset')
  const windowControls = useCapability('windowControls')
  const sc = useShortcut()
  return (
    <DragRegion
      className="box-content flex h-8.5 shrink-0 items-center gap-2 border-b border-line-chrome bg-surface-side pr-4 pt-px relative"
      style={{ paddingLeft: Math.max(controlsInset, EDGE_PADDING) }}
      testId="app-header"
    >
      <span className="flex shrink-0 items-center gap-1.5">
        <SidebarToggle />
        <NavButtons />
      </span>

      <span className="relative ml-1 flex min-w-0">
        <InboxPill counts={counts} onOpen={() => toggleInbox()} title={`Waiting (${sc('mod', 'I')})`} />
        <Inbox />
      </span>

      <span className="ml-auto flex shrink-0 items-center gap-3 self-stretch" data-tauri-drag-region>
        <UpdateLine waiting={autoApplyWaiting} />
        <UsageDonuts />
        <IconButton
          label="Settings"
          onClick={() => useStore.getState().toggleSettings(true)}
          testId="open-settings"
          align="right"
        >
          <GearIcon size={TOP_BAR_ICON} />
        </IconButton>
        {windowControls && <WindowControls />}
      </span>
    </DragRegion>
  )
}

function SidebarToggle() {
  const narrow = useNarrow()
  const shown = useStore((s) => (narrow ? s.over === 'sidebar' : !s.sidebarHidden))
  const sc = useShortcut()
  return (
    <IconButton
      ref={overToggles.sidebar}
      label={`${shown ? 'Hide' : 'Show'} sidebar (${sc('mod', 'B')})`}
      onClick={() => useStore.getState().toggleSidebar()}
      lit={shown}
      expanded={shown}
      testId="sidebar-toggle"
    >
      <SidebarIcon size={TOP_BAR_ICON} />
    </IconButton>
  )
}

function NavButtons() {
  const canBack = useStore((s) => canStep(s.nav, -1, (x) => screenExists(s, x)))
  const canForward = useStore((s) => canStep(s.nav, 1, (x) => screenExists(s, x)))
  const nav = useNavShortcut()
  return (
    <span className="flex items-center">
      <IconButton
        label={`Back (${nav(-1)})`}
        onClick={() => useStore.getState().goBack()}
        disabled={!canBack}
        testId="nav-back"
      >
        <StepIcon dir={-1} size={TOP_BAR_ICON} line={1.3} />
      </IconButton>
      <IconButton
        label={`Forward (${nav(1)})`}
        onClick={() => useStore.getState().goForward()}
        disabled={!canForward}
        testId="nav-forward"
      >
        <StepIcon dir={1} size={TOP_BAR_ICON} line={1.3} />
      </IconButton>
    </span>
  )
}

function GlobalKeys() {
  const toggleInbox = useStore((s) => s.toggleInbox)
  const focusSession = useStore((s) => s.focusSession)
  const openNextWaiting = useStore((s) => s.openNextWaiting)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const letter = letterOf(e)
      const mod = e.metaKey || e.ctrlKey
      const layers = useStore.getState()
      if (dialogOpen(layers)) return
      if (layers.paletteOpen && !(mod && letter === 'k')) return
      const dir = e.defaultPrevented ? null : navKeyOf(e)
      if (dir) {
        e.preventDefault()
        if (dir < 0) useStore.getState().goBack()
        else useStore.getState().goForward()
        return
      }
      if (mod && letter === 'k') {
        e.preventDefault()
        useStore.getState().togglePalette()
        return
      }
      if (mod && letter === 'i') {
        e.preventDefault()
        toggleInbox()
        return
      }
      if (mod && e.shiftKey && letter === 'a') {
        e.preventDefault()
        openNextWaiting()
        return
      }
      if (mod && letter === 'b') {
        e.preventDefault()
        if (e.altKey) useStore.getState().togglePanel()
        else useStore.getState().toggleSidebar()
        return
      }
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (mod && !e.shiftKey && digit) {
        const st = useStore.getState()
        const project = Object.values(st.projects)[Number(digit) - 1]
        if (project) {
          e.preventDefault()
          const first = Object.values(st.sessions).find((s) => s.projectId === project.id)
          if (first) focusSession(first.id)
        }
        return
      }
    }
    const onExternalNext = openNextWaiting
    const claimSideButton = (e: MouseEvent) => {
      if (navButtonOf(e.button)) e.preventDefault()
    }
    const onSideButton = (e: MouseEvent) => {
      const dir = navButtonOf(e.button)
      if (!dir) return
      e.preventDefault()
      if (dir < 0) useStore.getState().goBack()
      else useStore.getState().goForward()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', claimSideButton)
    window.addEventListener('mouseup', onSideButton)
    window.addEventListener('cc:next-waiting', onExternalNext)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', claimSideButton)
      window.removeEventListener('mouseup', onSideButton)
      window.removeEventListener('cc:next-waiting', onExternalNext)
    }
  }, [toggleInbox, focusSession, openNextWaiting])

  return null
}

function Toast() {
  const toast = useStore((s) => s.toast)
  const toastAt = useStore((s) => s.toastAt)
  const action = useStore((s) => s.toastAction)
  const setToast = useStore((s) => s.setToast)
  const [heldFor, setHeldFor] = useState<number | null>(null)
  const held = heldFor === toastAt
  useEffect(() => {
    if (!toast || held) return
    const t = setTimeout(() => setToast(null), action ? 8000 : 2500)
    return () => clearTimeout(t)
  }, [toast, toastAt, action, held, setToast])
  if (!toast) return null
  return (
    <div
      className="absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-md border border-line bg-surface-raised py-2 pl-3 pr-1.5 text-sm text-ink shadow-(--shadow-popover)"
      data-testid="toast"
      role="status"
      onMouseEnter={() => setHeldFor(toastAt)}
      onMouseLeave={() => setHeldFor(null)}
      onFocus={() => setHeldFor(toastAt)}
      onBlur={() => setHeldFor(null)}
    >
      <span>{toast}</span>
      {action && (
        <Button
          size="sm"
          data-testid="toast-action"
          onClick={() => {
            setToast(null)
            action.run()
          }}
        >
          {action.label}
        </Button>
      )}
      <IconButton
        label="Dismiss"
        onClick={() => setToast(null)}
        testId="toast-dismiss"
        placement="top"
        align="right"
      >
        <CloseIcon size={11} />
      </IconButton>
    </div>
  )
}
