import { useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { Fold } from '../../../components/Fold.jsx'
import { INDENT, rowButton } from '../layout.js'
import { ToolMark } from '../marks/ToolMark.jsx'

/**
 * The row a one-click start (`startSessionNow`) puts in the session's place until the session comes (#2786): the tool it
 * starts and the name the session will have, dimmed, taking no click. The session's own row replaces it at once, as the host
 * tells of it before it answers; a refusal folds it away beside the toast that says why
 */
export function PendingSessionRow({ projectId, sessions }: { projectId: string; sessions: readonly SessionSummary[] }) {
  const starting = useStore((s) => s.startingSessions[projectId])
  // The block lists its places' sessions too (#2677); the start is in the project itself, as `had` is
  const came = !!starting && sessions.some((s) => s.projectId === projectId && !starting.had.includes(s.id))
  // The tool stays drawn while the row folds away
  const [tool, setTool] = useState('')
  if (starting?.tool && starting.tool !== tool) setTool(starting.tool)
  return (
    <Fold open={!!starting?.tool && !came} instant={came}>
      <ul>
        <li className={`relative ${INDENT[1]} pr-1.5`} aria-busy="true" data-testid={`pending-session-${projectId}`}>
          <div className={`${rowButton(false, 'pr-3')} pointer-events-none opacity-60`}>
            <ToolMark tool={tool} state="idle" unread={false} />
            <span className="truncate">New session</span>
          </div>
        </li>
      </ul>
    </Fold>
  )
}
