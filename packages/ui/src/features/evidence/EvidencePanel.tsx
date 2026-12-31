import { useEffect } from 'react'
import { BranchIcon } from '../../components/icons.jsx'
import { Tooltip } from '../../components/primitives.jsx'
import { Button } from '../../components/Button.jsx'
import { evidenceProjectOf, useStore, PANEL_DEFAULT, type AppState } from '../../store/store.js'
import { PANEL_TABS } from '../../store/panelLayout.js'
import { PanelGroups } from './PanelTabs.jsx'
import { SidePanel } from '../../app/SidePanel.jsx'

const overlayOpened = (now: AppState, before: AppState) => now.overlay !== before.overlay && now.overlay !== null

export function EvidencePanel() {
  const open = useStore((s) => s.panelOpen)
  const projectId = useStore(evidenceProjectOf)
  const project = useStore((s) => (projectId ? s.projects[projectId] : undefined))
  const width = useStore((s) => s.panelWidth)
  const setPanelWidth = useStore((s) => s.setPanelWidth)
  const gitTabs = !!project?.git || !!project?.gitUnread || !project?.trusted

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
      if ((tab === 'git' || tab === 'history') && !gitTabs) return
      e.preventDefault()
      useStore.getState().setPanelTab(tab)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [projectId, gitTabs])

  if (!projectId || !project) return null

  return (
    <SidePanel
      id="evidence"
      open={open}
      width={width}
      defaultWidth={PANEL_DEFAULT}
      onWidth={setPanelWidth}
      leavesOver={overlayOpened}
      header={<ProjectAndBranch projectName={project.name} branch={project.git?.branch ?? null} />}
    >
      <PanelGroups projectId={projectId} project={project} gitTabs={gitTabs} />
    </SidePanel>
  )
}

function ProjectAndBranch({ projectName, branch }: { projectName: string; branch: string | null }) {
  const openBranches = useStore((s) => s.openBranches)
  return (
    <>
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
            <span className="font-mono truncate">{branch}</span>
          </Button>
        </Tooltip>
      )}
    </>
  )
}
