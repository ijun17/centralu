import { useEffect } from 'react'
import { DragRegion } from '../components/DragRegion.jsx'
import { useGivingWay } from '../components/givingWay.js'
import { IconButton } from '../components/IconButton.jsx'
import { SidebarIcon, StepIcon, TOP_BAR_ICON } from '../components/icons.jsx'
import { Inbox } from '../features/inbox/Inbox.jsx'
import { InboxPill } from '../features/inbox/InboxPill.jsx'
import { Clock } from '../features/schedules/Clock.jsx'
import { useAutoApplyUpdate } from '../features/settings/apply-update.js'
import { numberOnIcon } from '../store/inbox.js'
import { useCounts } from '../store/selectors.js'
import { canStep, screenExists, useStore } from '../store/store.js'
import { useCapability, usePlatform } from './PlatformProvider.jsx'
import { useNavShortcut, useShortcut } from './shortcut.js'
import { TopBarEnd } from './TopBarEnd.jsx'
import { overToggles, useSidebarShown } from './useNarrow.js'

const EDGE_PADDING = 16
const TIGHTER_BY = 28

export function TopBar() {
  const counts = useCounts()
  const { system } = usePlatform()
  const onIcon = useStore(numberOnIcon)
  useEffect(() => void system.setBadge(onIcon), [system, onIcon])
  const installed = useAutoApplyUpdate()

  const controlsInset = useCapability('windowControlsInset')
  const sc = useShortcut()
  const { away, refs } = useGivingWay(TIGHTER_BY)
  return (
    <DragRegion
      as="top-bar"
      className="box-content flex h-header shrink-0 items-center gap-2 border-b border-line-chrome bg-surface-side pr-4 pt-px relative has-data-[away=3]:gap-1 has-data-[away=4]:gap-1"
      style={{ paddingLeft: Math.max(controlsInset, EDGE_PADDING) }}
      testId="app-header"
    >
      <nav-buttons className="mr-1 flex shrink-0 items-center gap-1.5">
        <SidebarToggle />
        <NavButtons />
      </nav-buttons>

      <Clock away={away > 3} ref={refs.last} />
      <span className="relative flex min-w-min shrink-[9999]">
        <InboxPill counts={counts} onOpen={() => useStore.getState().toggleInbox()} title={`Waiting (${sc('mod', 'I')})`} />
        <Inbox />
      </span>

      <TopBarEnd installed={installed} away={away} refs={refs} />
    </DragRegion>
  )
}

function SidebarToggle() {
  const shown = useSidebarShown()
  const sc = useShortcut()
  return (
    <IconButton
      ref={overToggles.sidebar}
      label={`${shown ? 'Hide' : 'Show'} sidebar (${sc('mod', 'B')})`}
      onClick={() => useStore.getState().toggleSidebar()}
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
