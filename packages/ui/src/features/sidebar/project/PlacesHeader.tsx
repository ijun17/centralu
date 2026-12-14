import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { MachineBadge, NameBadge } from '../../machines/MachineTag.jsx'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'
import { ProjectFold } from './ProjectFold.jsx'

export function PlacesHeader({
  project,
  folded,
  onToggleFold,
  sessions,
}: {
  project: ProjectInfo
  folded: boolean
  onToggleFold: () => void
  sessions: SessionSummary[]
}) {
  const summary = foldSummary(sessions)
  const foldShown = usePresence(summary.length > 0).shown
  const hubName = project.placeOf?.hubName
  return (
    <header
      className="group -my-1.5 flex cursor-pointer items-center gap-2 py-1.5 pl-1 pr-3 transition-colors [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))]:bg-surface-hover/25 [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))_[data-fold-trigger]_button]:text-ink"
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button')) return
        onToggleFold()
      }}
    >
      <ProjectFold name={project.name} folded={folded} onToggle={onToggleFold} />
      <span className="flex min-w-0 items-baseline gap-1">
        <span className="truncate text-md font-medium tracking-tight text-ink" data-testid={`project-header-${project.name}`}>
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
