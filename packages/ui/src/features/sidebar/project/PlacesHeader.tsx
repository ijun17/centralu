import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { MachineBadge, NameBadge } from '../../machines/MachineTag.jsx'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'
import { projectRow } from '../layout.js'
import { ProjectFold } from './ProjectFold.jsx'

export function PlacesHeader({
  project,
  folded,
  hidesScreen,
  onToggleFold,
  sessions,
}: {
  project: ProjectInfo
  folded: boolean
  hidesScreen: boolean
  onToggleFold: () => void
  sessions: SessionSummary[]
}) {
  const summary = foldSummary(sessions)
  const foldShown = usePresence(summary.length > 0).shown
  const hubName = project.placeOf?.hubName
  return (
    <header
      className={projectRow(hidesScreen)}
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button')) return
        onToggleFold()
      }}
    >
      <ProjectFold name={project.name} folded={folded} onToggle={onToggleFold} />
      <span className="flex min-w-0 items-baseline gap-1">
        <span className="truncate font-medium tracking-tight text-ink" data-testid={`project-header-${project.name}`}>
          {project.name}
        </span>
        {project.machine ? (
          <MachineBadge machine={project.machine} testId={`project-machine-${project.name}`} className="-translate-y-px" />
        ) : (
          hubName && <NameBadge name={hubName} testId={`project-machine-${project.name}`} className="-translate-y-px" />
        )}
      </span>
      {foldShown && <FoldSummary name={project.name} counts={summary} />}
    </header>
  )
}
