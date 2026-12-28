import { useMemo } from 'react'
import { LAYOUT_ROOT, readSidebarLayout, type LayoutCondition, type LayoutList, type LayoutNode } from '@cc/protocol/sidebar-layout'
import { ErrorBoundary } from '../../../app/ErrorBoundary.jsx'
import { usePlatform } from '../../../app/PlatformProvider.jsx'
import { useStore } from '../../../store/store.js'
import { AddProjectButton } from '../AddProjectButton.jsx'
import { FolderMissing } from '../../project/FolderMissing.jsx'
import { FirstReadFailed, NoProjects } from '../NoProjects.jsx'
import { DrawnNodes, StartingHere } from './DrawnNodes.jsx'
import { idsOf, sidebarLists, useLists } from './lists.js'
import { projectFlag } from './onScreen.js'
import { AskedAboveTheLayout, HeldMenus } from './HeldMenus.jsx'

type Wanted = LayoutList | 'add-project'

const hasPlaceFor = (nodes: readonly LayoutNode[], wanted: Wanted, isTrue: (when: LayoutCondition) => boolean): boolean =>
  nodes.some((node) => {
    if (node.kind === 'text') return false
    if (node.list === wanted) return true
    if (node.when && !isTrue(node.when)) return false
    return node.name === wanted || hasPlaceFor(node.inside, wanted, isTrue)
  })

const useHasPlaceFor = (nodes: readonly LayoutNode[], wanted: Wanted, projectId: string | null = null): boolean =>
  useStore((s) =>
    hasPlaceFor(nodes, wanted, (when) => ('list' in when ? idsOf(sidebarLists(s), when.list, { projectId, appKey: null }).length > 0 : projectId !== null && projectFlag(s, projectId, when.flag))),
  )

function StartingAbove({ nodes, projectId }: { nodes: readonly LayoutNode[]; projectId: string }) {
  return !useHasPlaceFor(nodes, 'project.sessions', projectId) && <StartingHere projectId={projectId} />
}

function WhatTheLayoutHasNoPlaceFor({ nodes }: { nodes: readonly LayoutNode[] }) {
  const projects = useLists((l) => l.projects)
  const listsProjects = useHasPlaceFor(nodes, 'projects')
  const addsProjects = useHasPlaceFor(nodes, 'add-project')
  return (
    <div className="shrink-0 px-2">
      <FirstReadFailed />
      {projects.length === 0 && !listsProjects && <NoProjects />}
      {projects.length === 0 && !addsProjects && (
        <div className="flex justify-center py-1">
          <AddProjectButton />
        </div>
      )}
      {projects.map((id) => <FolderMissing key={id} projectId={id} />)}
      {projects.map((id) => (
        <StartingAbove key={id} nodes={nodes} projectId={id} />
      ))}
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
