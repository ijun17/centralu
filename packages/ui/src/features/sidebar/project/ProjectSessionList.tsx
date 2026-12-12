import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { SessionSummary } from '@cc/core'
import type { ProjectAppSessions } from '../tree.js'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { ownOrder } from '../reorder.js'
import { SessionListRows } from '../rows/SessionListRow.jsx'

export function ProjectSessionList({
  projectId,
  sessions,
  groupedSessions,
  renaming,
  setRenaming,
  sessionMenu,
  setSessionMenu,
  setHandingOff,
  setConfirming,
}: {
  projectId: string
  sessions: SessionSummary[]
  groupedSessions: ProjectAppSessions
  renaming: string | null
  setRenaming: (id: string | null) => void
  sessionMenu: { id: string; el: HTMLElement } | null
  setSessionMenu: Dispatch<SetStateAction<{ id: string; el: HTMLElement } | null>>
  setHandingOff: (id: string | null) => void
  setConfirming: (id: string | null) => void
}) {
  const focusedSessionId = useSelectedSessionId()
  // Read at the drop, so the handler stays one function and unchanged rows are not redrawn (SessionListRow)
  const latest = useRef({ sessions, byApp: groupedSessions.byApp })
  useLayoutEffect(() => {
    latest.current = { sessions, byApp: groupedSessions.byApp }
  })
  const onReorder = useCallback(
    (rowId: string, draggedId: string, before: boolean) => {
      const { sessions: listed, byApp } = latest.current
      // An app-owned row belongs by its appId, not its position
      if ([...byApp.values()].some((owned) => owned.some((session) => session.id === draggedId))) return
      const order = ownOrder(listed, projectId, draggedId, rowId, before)
      if (order) void useStore.getState().reorderSessions(projectId, order)
    },
    [projectId],
  )
  // The first session is always a row, so no sessions is no rows
  if (groupedSessions.project.length === 0) return null
  return (
    <ul>
      <SessionListRows
        sessions={groupedSessions.project}
        projectId={projectId}
        onReorder={onReorder}
        focusedSessionId={focusedSessionId}
        renaming={renaming}
        setRenaming={setRenaming}
        sessionMenu={sessionMenu}
        setSessionMenu={setSessionMenu}
        setHandingOff={setHandingOff}
        setConfirming={setConfirming}
      />
    </ul>
  )
}
