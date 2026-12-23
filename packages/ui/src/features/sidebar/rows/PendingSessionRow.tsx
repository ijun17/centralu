import { useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { Fold } from '../../../components/Fold.jsx'
import { INDENT, rowButton } from '../layout.js'
import { ToolMark } from '../marks/ToolMark.jsx'

export function PendingSessionRow({ projectId, sessions }: { projectId: string; sessions: readonly SessionSummary[] }) {
  const starting = useStore((s) => s.startingSessions[projectId])
  const came = !!starting && sessions.some((s) => s.projectId === projectId && !starting.had.includes(s.id))
  const [tool, setTool] = useState('')
  if (starting?.tool && starting.tool !== tool) setTool(starting.tool)
  return (
    <Fold open={!!starting?.tool && !came} instant={came}>
      <ul>
        <li className={`relative ${INDENT[1]} pr-1.5`} aria-busy="true" data-testid={`pending-session-${projectId}`}>
          <div className={`${rowButton(false, 'pr-3')} pointer-events-none opacity-60`}>
            <ToolMark tool={tool} state="idle" look="finished" />
            <span className="truncate">New session</span>
          </div>
        </li>
      </ul>
    </Fold>
  )
}
