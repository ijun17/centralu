import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { IconButton } from '../../../components/IconButton.jsx'
import { ChevronIcon } from '../../../components/icons.jsx'
import { MachineBadge, NameBadge } from '../../machines/MachineTag.jsx'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { GUTTER_WIDTH, DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'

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
      <span data-fold-trigger className={`-my-1 -mr-2 flex ${GUTTER_WIDTH} shrink-0 justify-center self-center`}>
        <IconButton
          label={folded ? `Expand ${project.name}` : `Collapse ${project.name}`}
          onClick={onToggleFold}
          testId={`project-fold-${project.name}`}
          className={DISCLOSURE_BUTTON}
        >
          <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
        </IconButton>
      </span>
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
