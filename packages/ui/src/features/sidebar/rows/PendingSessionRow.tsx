import { useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { Fold } from '../../../components/Fold.jsx'
import { groupRow, ROW_PAD } from '../layout.js'
import { ToolMark } from '../marks/ToolMark.jsx'

export function PendingSessionRow({ projectId, sessions }: { projectId: string; sessions: readonly SessionSummary[] }) {
  const starting = useStore((s) => s.startingSessions[projectId])
  const came = !!starting && sessions.some((s) => s.projectId === projectId && !starting.had.includes(s.id))
  const [tool, setTool] = useState('')
  if (starting?.tool && starting.tool !== tool) setTool(starting.tool)
  return (
    <Fold open={!!starting?.tool && !came} instant={came}>
      <ul>
        <li className={`${groupRow(1, false)} ${ROW_PAD} pointer-events-none gap-2 opacity-60`} aria-busy="true" data-testid={`pending-session-${projectId}`}>
          <ToolMark tool={tool} state="idle" look="finished" />
          <span className="truncate">New session</span>
        </li>
      </ul>
    </Fold>
  )
}
