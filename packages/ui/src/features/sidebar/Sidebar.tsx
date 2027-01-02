import { useRef, useState } from 'react'
import { useOurs } from '../../page/templates.js'
import { useStore, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from '../../store/store.js'
import { blockProjectIds } from '../../store/names.js'
import { ResizeHandle } from '../../components/ResizeHandle.jsx'
import { SIDEBAR_VARS } from '../../components/RowMenu.jsx'
import { AddProjectButton } from './AddProjectButton.jsx'
import { AssistantButton } from './AssistantButton.jsx'
import { DrawnSidebar } from './drawn/DrawnSidebar.jsx'
import { useShownLayout } from './drawn/useShownLayout.js'
import { GridButton } from './GridButton.jsx'
import { ROW_END } from './layout.js'
import { FirstReadFailed, NoProjects } from './NoProjects.jsx'
import { ReportButton } from './ReportButton.jsx'
import { SearchField } from '../palette/SearchField.jsx'
import { OverlayScrollbar } from '../../components/OverlayScrollbar.jsx'
import { ProjectBlock } from './project/ProjectBlock.jsx'
import { OVER_SLIDE, screenChanged, useOver, useSidebarShown } from '../../app/useNarrow.js'
import { useTextZoom } from '../../app/textZoom.js'

export function Sidebar() {
  const drawn = useShownLayout()
  const width = useStore((s) => s.sidebarWidth)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const zoom = useTextZoom()
  const asideRef = useRef<HTMLElement>(null)
  const ours = useOurs(asideRef)
  const { narrow } = useOver('sidebar', asideRef, screenChanged)
  const shown = useSidebarShown()
  const [was, setWas] = useState(shown)
  const [moving, setMoving] = useState(false)
  if (was !== shown) {
    setWas(shown)
    setMoving(true)
  }
  return (
    <side-bar
      role="complementary"
      ref={asideRef}
      inert={!shown}
      className={`flex h-full flex-col overflow-hidden border-line bg-surface-side ${
        narrow
          ? `absolute inset-y-0 left-0 z-30 border-r ${OVER_SLIDE} ${shown ? '' : '-translate-x-full opacity-0'}`
          : `relative shrink ${moving ? 'transition-[width,min-width] duration-200 ease-out motion-reduce:transition-none' : ''} ${shown ? 'border-r' : ''}`
      }`}
      style={{
        width: narrow ? `min(${width}px, 100% - 48px)` : shown ? width : 0,
        minWidth: narrow || !shown ? 0 : SIDEBAR_MIN / zoom,
        ...SIDEBAR_VARS,
      }}
      data-testid="sidebar"
      data-shown={String(shown)}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget) setMoving(false)
      }}
    >
      <ResizeHandle
        side="right"
        min={SIDEBAR_MIN / zoom}
        max={SIDEBAR_MAX}
        onResize={setSidebarWidth}
        onReset={() => setSidebarWidth(SIDEBAR_DEFAULT)}
        testId="sidebar-resize"
      />
      {ours && (drawn === null ? <PresentSidebar /> : <DrawnSidebar text={drawn} otherwise={<PresentSidebar />} />)}
    </side-bar>
  )
}

export function SidebarFailureInTheMiddle() {
  const inSidebar = useSidebarShown()
  return (
    <div className="m-auto max-w-sm">
      <FirstReadFailed here={!inSidebar} />
    </div>
  )
}

export const SearchBox = ({ className = '' }: { className?: string }) => (
  <search-box className={`block ${className}`}>
    <SearchField />
  </search-box>
)

export const AddProject = () => (
  <add-project className={ROW_END}>
    <AddProjectButton />
  </add-project>
)

function PresentSidebar() {
  return (
    <>
      <side-nav className="flex shrink-0 flex-col px-2 pt-2.5">
        <SearchBox className="mb-2" />
        <AssistantButton />
        <GridButton />
        <ReportButton />
      </side-nav>
      <projects-header className="mt-5 flex shrink-0 items-center gap-0.5 pb-1 pl-4.25 pr-2" data-testid="sidebar-projects-head">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-faint">Projects</span>
        <AddProject />
      </projects-header>
      <ProjectList />
    </>
  )
}

export function ProjectList() {
  const projectIds = useStore((s) => blockProjectIds(s.projects).join(','))
  const ids = projectIds ? projectIds.split(',') : []
  const listRef = useRef<HTMLDivElement>(null)
  return (
    <project-list className="relative flex min-h-[4.5rem] flex-1 flex-col">
      <div ref={listRef} className="cc-scroll-overlay min-h-0 flex-1 overflow-y-auto" data-testid="sidebar-projects">
        <FirstReadFailed />
        {ids.length === 0 ? (
          <NoProjects />
        ) : (
          <div className="cc-fade px-2 pb-2.5 pt-px">
            {ids.map((id) => (
              <ProjectBlock key={id} projectId={id} />
            ))}
          </div>
        )}
      </div>
      <div className="absolute inset-y-0 right-1 w-0">
        <OverlayScrollbar scrollRef={listRef} testId="sidebar-scrollbar" />
      </div>
    </project-list>
  )
}
