import { useMemo } from 'react'
import { LAYOUT_ROOT, readSidebarLayout, type LayoutList, type LayoutNode } from '@cc/protocol/sidebar-layout'
import { ErrorBoundary } from '../../../app/ErrorBoundary.jsx'
import { usePlatform } from '../../../app/PlatformProvider.jsx'
import { AddProjectButton } from '../AddProjectButton.jsx'
import { NoProjects } from '../NoProjects.jsx'
import { DrawnNodes, StartingHere } from './DrawnNodes.jsx'
import { useLists } from './lists.js'
import { AskedAboveTheLayout, HeldMenus } from './HeldMenus.jsx'

const hasPlaceFor = (nodes: readonly LayoutNode[], wanted: LayoutList | 'add-project'): boolean =>
  nodes.some((node) => node.kind === 'element' && (node.list === wanted || node.name === wanted || hasPlaceFor(node.inside, wanted)))

function WhatTheLayoutHasNoPlaceFor({ nodes }: { nodes: readonly LayoutNode[] }) {
  const projects = useLists((l) => l.projects)
  return (
    <div className="shrink-0 px-2">
      {projects.length === 0 && !hasPlaceFor(nodes, 'projects') && <NoProjects />}
      {projects.length === 0 && !hasPlaceFor(nodes, 'add-project') && (
        <div className="flex justify-center py-1">
          <AddProjectButton />
        </div>
      )}
      {!hasPlaceFor(nodes, 'project.sessions') && projects.map((id) => <StartingHere key={id} projectId={id} />)}
    </div>
  )
}

export function DrawnSidebar({ text, otherwise }: { text: string; otherwise: React.ReactNode }) {
  const platform = usePlatform()
  const reading = useMemo(() => readSidebarLayout(text), [text])
  if (!reading.ok) return otherwise
  return (
    <ErrorBoundary key={text} platform={platform} instead={otherwise}>
      <AskedAboveTheLayout />
      <WhatTheLayoutHasNoPlaceFor nodes={reading.layout.nodes} />
      <style>{reading.layout.css}</style>
      <div className={LAYOUT_ROOT} data-testid="drawn-sidebar">
        <DrawnNodes nodes={reading.layout.nodes} />
      </div>
      <HeldMenus />
    </ErrorBoundary>
  )
}
