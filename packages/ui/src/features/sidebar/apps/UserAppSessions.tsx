import type { SessionSummary } from '@cc/core'
import { SessionChildRow } from '../rows/SessionChildRow.jsx'

/**
 * A user-folder app's sessions (its `run_agent` agents, a builder an earlier build made): their one row, as they have no project and can
 * still wait on the person. A project-less session no listed app claims has no row; search, palette and inbox reach it.
 */
export function UserAppSessions({ sessions: own }: { sessions: SessionSummary[] }) {
  // Onto the grid like any session row; it carries no project, so no project screen takes it
  return own.map((s) => <SessionChildRow key={s.id} s={s} testId={`app-session-row-${s.id}`} />)
}
