import type { ProjectInfo } from '@cc/protocol/client'
import { Tooltip } from '../../../components/primitives.jsx'

export function ProjectMarks({ project }: { project: ProjectInfo }) {
  const denied = project.git?.denied === true

  return (
    <span className="readout flex shrink-0 items-center gap-1.5 text-2xs text-ink-faint">
      {denied && (
        <Tooltip content="Folder access permission required" testId={`git-denied-tip-${project.name}`}>
          <span className="text-ink-muted" data-testid={`git-denied-${project.name}`}>
            !
          </span>
        </Tooltip>
      )}
    </span>
  )
}
