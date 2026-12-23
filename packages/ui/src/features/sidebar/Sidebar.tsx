import { errorMessage } from '@cc/protocol/client'
import { useRef, useState } from 'react'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useStore, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useTextZoom } from '../../store/store.js'
import { blockProjectIds } from '../../store/names.js'
import { ResizeHandle } from '../../components/ResizeHandle.jsx'
import { FolderPlusIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { AddRemoteProjectDialog } from '../machines/AddRemoteProjectDialog.jsx'
import { SIDEBAR_VARS } from './layout.js'
import { AssistantButton } from './AssistantButton.jsx'
import { GridButton } from './GridButton.jsx'
import { ReportButton } from './ReportButton.jsx'
import { SearchField } from '../palette/SearchField.jsx'
import { OverlayScrollbar } from '../../components/OverlayScrollbar.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { ProjectBlock } from './project/ProjectBlock.jsx'
import { UserApps } from './apps/UserApps.jsx'
import { AddProjectMachines } from './menus/AddProjectMachines.jsx'
import { OVER_SLIDE, useOver } from '../../app/useNarrow.js'

export function Sidebar() {
  const projectIds = useStore((s) => blockProjectIds(s.projects).join(','))
  const ids = projectIds ? projectIds.split(',') : []
  const listed = useStore((s) => s.workspaceReady)
  const machineIds = useStore((s) => Object.keys(s.machines).join(','))
  const machines = machineIds ? machineIds.split(',') : []
  const [addingOn, setAddingOn] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const addAnchor = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const width = useStore((s) => s.sidebarWidth)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const zoom = useTextZoom()
  const platform = usePlatform()
  const addProject = useStore((s) => s.addProject)
  const setToast = useStore((s) => s.setToast)
  const [adding, setAdding] = useState(false)
  const asideRef = useRef<HTMLElement>(null)
  const { narrow, over } = useOver('sidebar', asideRef)
  const hidden = useStore((s) => s.sidebarHidden)
  const shown = narrow ? over : !hidden
  const [was, setWas] = useState(shown)
  const [moving, setMoving] = useState(false)
  if (was !== shown) {
    setWas(shown)
    setMoving(true)
  }
  const pickHere = async () => {
    setAdding(true)
    try {
      const picked = await platform.system.pickDirectory()
      if (picked) await addProject(picked)
    } catch (e) {
      setToast(errorMessage(e))
    } finally {
      setAdding(false)
    }
  }

  return (
    <aside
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
      data-shown={shown}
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
      <div className="shrink-0">
        <div className="px-2 pt-2">
          <SearchField />
        </div>
        <div className="flex flex-col gap-1.5 px-2 pb-1 pt-1.5">
          <AssistantButton />
          <GridButton />
          <ReportButton />
        </div>
      </div>
      <div className="mt-4 flex shrink-0 items-center gap-0.5 pb-1 pl-4 pr-2" data-testid="sidebar-projects-head">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-faint">Projects</span>
        <span ref={addAnchor} className="flex">
          <IconButton
            label="Add a folder as a project"
            onClick={() => {
              if (machines.length > 0) setChoosing((v) => !v)
              else void pickHere()
            }}
            disabled={adding}
            haspopup={machines.length > 0 ? 'menu' : undefined}
            testId="add-project"
            align="right"
          >
            <FolderPlusIcon size={14} />
          </IconButton>
        </span>
      </div>
      <div className="relative flex min-h-[4.5rem] flex-1 flex-col">
        <div ref={listRef} className="cc-scroll-overlay min-h-0 flex-1 overflow-y-auto" data-testid="sidebar-projects">
          {ids.length === 0 && !listed ? (
            <SidebarSkeleton />
          ) : ids.length === 0 ? (
            <EmptyState size="sm" className="cc-fade px-4 py-6">
              No projects yet.
              <br />
              Start with the buttons beside <span className="text-ink-muted">Projects</span> above: an existing folder or a
              new add-on.
            </EmptyState>
          ) : (
            <div className="cc-fade flex flex-col gap-1.5 px-2 py-1.5">
              {ids.map((id) => (
                <ProjectBlock key={id} projectId={id} />
              ))}
            </div>
          )}
        </div>
        <div className="absolute inset-y-0 right-1 w-0">
          <OverlayScrollbar scrollRef={listRef} testId="sidebar-scrollbar" />
        </div>
      </div>
      <div
        className="max-h-[45%] min-h-0 shrink overflow-y-auto border-t border-line empty:hidden"
        data-testid="sidebar-bottom"
      >
        <UserApps />
      </div>
      <AddProjectMachines
        open={choosing}
        machines={machines}
        anchorEl={addAnchor.current}
        onClose={() => setChoosing(false)}
        onPick={(machine) => {
          setChoosing(false)
          if (machine) setAddingOn(machine)
          else void pickHere()
        }}
      />
      {addingOn && <AddRemoteProjectDialog machine={addingOn} onClose={() => setAddingOn(null)} />}
    </aside>
  )
}

function SidebarSkeleton() {
  return (
    <div
      className="cc-skeleton flex flex-col gap-1.5 px-2 py-1.5"
      role="status"
      aria-label="Loading projects"
      data-testid="sidebar-skeleton"
    >
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-2.5 rounded-lg bg-surface-raised px-2 py-2.5 ring-1 ring-inset ring-surface-selected">
          <div className="h-3 w-1/3 animate-pulse rounded-md bg-surface-hover/50" />
          {[0, 1].map((r) => (
            <div key={r} className="flex items-center gap-2 pl-6">
              <div className="size-[17px] shrink-0 animate-pulse rounded-md bg-surface-hover/50" />
              <div
                className="h-2.5 animate-pulse rounded-md bg-surface-hover/50"
                style={{ width: r === 0 ? '58%' : '44%' }}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
