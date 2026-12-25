import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { SessionListRows } from '../rows/SessionListRow.jsx'
import { useRowsUi } from '../rows/rowsUi.js'
import { ProjectSessionDialogs } from '../project/ProjectSessionDialogs.jsx'

const NO_REORDER = () => {}

export function ProjectAppSessions({ sessions, projectId, folded }: { sessions: SessionSummary[]; projectId: string; folded: boolean }) {
  const selected = useSelectedSessionId()
  const defaultTool = useStore((s) => s.projects[projectId]?.defaultTool ?? '')
  const { rows, dialogs } = useRowsUi()
  return (
    <>
      {!folded && (
        <SessionListRows
          sessions={sessions}
          projectId={projectId}
          inApp
          onReorder={NO_REORDER}
          focusedSessionId={selected}
          {...rows}
        />
      )}
      <ProjectSessionDialogs
        defaultTool={defaultTool}
        sessions={sessions}
        {...dialogs}
      />
    </>
  )
}
