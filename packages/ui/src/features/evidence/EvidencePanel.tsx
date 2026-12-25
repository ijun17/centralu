import { useEffect, useRef, useState } from 'react'
import { BranchIcon, ChevronIcon } from '../../components/icons.jsx'
import { Tooltip } from '../../components/primitives.jsx'
import { Button } from '../../components/Button.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { useShortcut } from '../../app/shortcut.js'
import { evidenceProjectOf, useStore, PANEL_DEFAULT, PANEL_MAX, PANEL_MIN, useTextZoom } from '../../store/store.js'
import { PANEL_TABS } from '../../store/panelLayout.js'
import { DragRegion } from '../../components/DragRegion.jsx'
import { ResizeHandle } from '../../components/ResizeHandle.jsx'
import { PanelGroups } from './PanelTabs.jsx'
import { OVER_SLIDE, overToggles, useOver } from '../../app/useNarrow.js'

export function EvidencePanel() {
  const open = useStore((s) => s.panelOpen)
  const projectId = useStore(evidenceProjectOf)
  const project = useStore((s) => (projectId ? s.projects[projectId] : undefined))
  const width = useStore((s) => s.panelWidth)
  const setPanelWidth = useStore((s) => s.setPanelWidth)
  const zoom = useTextZoom()
  const [resizing, setResizing] = useState(false)
  const isRepo = !!project?.git || !!project?.gitUnread
  const overRef = useRef<HTMLElement>(null)
  const { narrow, over } = useOver('panel', overRef)
  const [overOnce, setOverOnce] = useState(over)
  if (over && !overOnce) setOverOnce(true)

  useEffect(() => {
    if (projectId) void useStore.getState().loadCommandRuns(projectId)
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return
      const digit = /^Digit([1-4])$/.exec(e.code)?.[1]
      if (!digit) return
      const tab = PANEL_TABS[Number(digit) - 1]!
      if ((tab === 'git' || tab === 'history') && !isRepo) return
      e.preventDefault()
      useStore.getState().setPanelTab(tab)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [projectId, isRepo])

  if (!projectId || !project) return null

  if (narrow) {
    return (
      <>
        <aside className="relative flex h-full shrink-0 flex-col border-l border-line-chrome bg-surface-side" style={{ width: RAIL_W }} data-testid="evidence-rail-shell">
          <CollapsedRail />
        </aside>
        <aside
          ref={overRef}
          inert={!over}
          className={`absolute inset-y-0 right-0 z-30 flex flex-col overflow-hidden border-l border-line-chrome bg-surface-side ${OVER_SLIDE} ${
            over ? '' : 'translate-x-full opacity-0'
          }`}
          style={{ width: `min(${width}px, 100% - 48px)` }}
          data-testid={over ? 'evidence-panel' : 'evidence-over-closed'}
        >
          {overOnce && (
            <>
              <PanelHeader projectName={project.name} branch={project.git?.branch ?? null} />
              <PanelGroups projectId={projectId} project={project} isRepo={isRepo} />
            </>
          )}
        </aside>
      </>
    )
  }

  return (
    <aside
      className={`relative flex h-full min-w-0 shrink flex-col overflow-hidden border-l border-line-chrome bg-surface-side ${
        resizing ? '' : 'transition-[width] duration-200 ease-out motion-reduce:transition-none'
      }`}
      style={{ width: open ? width : RAIL_W }}
      data-testid={open ? 'evidence-panel' : 'evidence-rail-shell'}
    >
      {open ? (
        <>
          <ResizeHandle
            side="left"
            min={PANEL_MIN / zoom}
            max={PANEL_MAX}
            onResize={setPanelWidth}
            onReset={() => setPanelWidth(PANEL_DEFAULT)}
            onDraggingChange={setResizing}
            testId="evidence-resize"
          />
          <PanelHeader projectName={project.name} branch={project.git?.branch ?? null} />
          <PanelGroups projectId={projectId} project={project} isRepo={isRepo} />
        </>
      ) : (
        <CollapsedRail />
      )}
    </aside>
  )
}

const PANEL_FOLD_ICON = 16

const RAIL_W = 32

function PanelHeader({ projectName, branch }: { projectName: string; branch: string | null }) {
  const togglePanel = useStore((s) => s.togglePanel)
  const sc = useShortcut()
  const openBranches = useStore((s) => s.openBranches)

  return (
    <DragRegion className="flex h-header items-center gap-2 border-b border-line-chrome px-3">
      <span className="truncate text-sm text-ink" data-testid="evidence-project">
        {projectName}
      </span>
      {branch && (
        <Tooltip content="Switch branch">
          <Button
            variant="ghost"
            size="xs"
            className="flex min-w-0 items-center gap-1 py-0.5"
            onClick={openBranches}
            data-testid="evidence-branch"
          >
            <BranchIcon size={12} />
            <span className="readout truncate">{branch}</span>
          </Button>
        </Tooltip>
      )}
      <span className="ml-auto flex shrink-0">
        <IconButton
          label={`Collapse panel (${sc('mod', 'alt', 'B')})`}
          onClick={() => togglePanel(false)}
          testId="evidence-close"
          align="right"
        >
          <ChevronIcon open={false} size={PANEL_FOLD_ICON} />
        </IconButton>
      </span>
    </DragRegion>
  )
}

function CollapsedRail() {
  const togglePanel = useStore((s) => s.togglePanel)
  const sc = useShortcut()

  return (
    <div className="flex h-full w-8 shrink-0 flex-col items-center" data-testid="evidence-rail">
      <DragRegion className="flex h-header w-full shrink-0 items-center justify-center">
        <IconButton
          ref={overToggles.panel}
          label={`Expand panel (${sc('mod', 'alt', 'B')})`}
          onClick={() => togglePanel(true)}
          testId="evidence-open"
          align="right"
        >
          <span className="inline-flex rotate-180">
            <ChevronIcon open={false} size={PANEL_FOLD_ICON} />
          </span>
        </IconButton>
      </DragRegion>
    </div>
  )
}
