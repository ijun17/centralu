import type { SessionSummary } from '@cc/core'
import { SessionChildRow } from '../rows/SessionChildRow.jsx'

export function UserAppSessions({ sessions: own }: { sessions: SessionSummary[] }) {
  return own.map((s) => <SessionChildRow key={s.id} s={s} testId={`app-session-row-${s.id}`} />)
}
