import { useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { SessionListRows } from '../rows/SessionListRow.jsx'
import { ProjectSessionDialogs } from '../project/ProjectSessionDialogs.jsx'

const NO_REORDER = () => {}

export function ProjectAppSessions({ sessions, projectId, folded }: { sessions: SessionSummary[]; projectId: string; folded: boolean }) {
  const selected = useSelectedSessionId()
  const defaultTool = useStore((s) => s.projects[projectId]?.defaultTool ?? '')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [handingOff, setHandingOff] = useState<string | null>(null)
  const [sessionMenu, setSessionMenu] = useState<{ id: string; el: HTMLElement } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  return (
    <>
      {!folded && (
        <SessionListRows
          sessions={sessions}
          projectId={projectId}
          inApp
          onReorder={NO_REORDER}
          focusedSessionId={selected}
          renaming={renaming}
          setRenaming={setRenaming}
          sessionMenu={sessionMenu}
          setSessionMenu={setSessionMenu}
          setHandingOff={setHandingOff}
          setConfirming={setConfirming}
        />
      )}
      <ProjectSessionDialogs
        defaultTool={defaultTool}
        sessions={sessions}
        confirming={confirming}
        setConfirming={setConfirming}
        handingOff={handingOff}
        setHandingOff={setHandingOff}
      />
    </>
  )
}
