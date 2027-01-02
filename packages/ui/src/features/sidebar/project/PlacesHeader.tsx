import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { MachineBadge, NameBadge } from '../../machines/MachineTag.jsx'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'
import { COUNTS_AND_ACTIONS, END_COLUMN, PROJECT_NAME, projectRow } from '../layout.js'
import { ProjectFold } from './ProjectFold.jsx'

export function PlacesHeader({
  project,
  folded,
  away,
  onScreen,
  onToggleFold,
  sessions,
}: {
  project: ProjectInfo
  folded: boolean
  away: boolean
  onScreen: boolean
  onToggleFold: () => void
  sessions: SessionSummary[]
}) {
  const summary = foldSummary(sessions)
  const foldShown = usePresence(summary.length > 0).shown
  const hubName = project.placeOf?.hubName
  return (
    <project-row
      project={project.name}
      folded={folded}
      selected={onScreen}
      away={away}
      className={projectRow(onScreen)}
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button')) return
        onToggleFold()
      }}
    >
      <ProjectFold name={project.name} folded={folded} onToggle={onToggleFold} />
      <project-name className={PROJECT_NAME}>
        <span className="truncate font-medium tracking-tight text-ink" data-testid={`project-header-${project.name}`}>
          {project.name}
        </span>
        {project.machine ? (
          <MachineBadge machine={project.machine} testId={`project-machine-${project.name}`} className="-translate-y-px" />
        ) : (
          hubName && <NameBadge name={hubName} testId={`project-machine-${project.name}`} className="-translate-y-px" />
        )}
      </project-name>
      {foldShown && (
        <span className={COUNTS_AND_ACTIONS}>
          <FoldSummary name={project.name} counts={summary} />
          <span className={END_COLUMN} />
        </span>
      )}
    </project-row>
  )
}
