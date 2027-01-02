import { useCallback, useLayoutEffect, useRef } from 'react'
import type { SessionSummary } from '@cc/core'
import type { ProjectAppSessions } from '../tree.js'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { ownOrder } from '../../../app/reorder.js'
import type { RowsUi } from '../rows/rowsUi.js'
import { SessionListRows } from '../rows/SessionListRow.jsx'

export function ProjectSessionList({
  projectId,
  project,
  sessions,
  groupedSessions,
  ...rows
}: {
  projectId: string
  project: string
  sessions: SessionSummary[]
  groupedSessions: ProjectAppSessions
} & RowsUi) {
  const focusedSessionId = useSelectedSessionId()
  const latest = useRef({ sessions, byApp: groupedSessions.byApp })
  useLayoutEffect(() => {
    latest.current = { sessions, byApp: groupedSessions.byApp }
  })
  const onReorder = useCallback(
    (rowId: string, draggedId: string, before: boolean) => {
      const { sessions: listed, byApp } = latest.current
      if ([...byApp.values()].some((owned) => owned.some((session) => session.id === draggedId))) return
      const order = ownOrder(listed, projectId, draggedId, rowId, before)
      if (order) void useStore.getState().reorderSessions(projectId, order)
    },
    [projectId],
  )
  if (groupedSessions.project.length === 0) return null
  return (
    <ul>
      <SessionListRows
        sessions={groupedSessions.project}
        projectId={projectId}
        project={project}
        onReorder={onReorder}
        focusedSessionId={focusedSessionId}
        {...rows}
      />
    </ul>
  )
}
