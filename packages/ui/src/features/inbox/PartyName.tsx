import { turnStop, type AgentLook, type MailParty, type SessionState } from '@cc/protocol/client'
import { partyName, sessionLook } from '@cc/core'
import { StateDot, turnStopLabel } from '../../components/primitives.jsx'
import { useStore, type AppState } from '../../store/store.js'

const DOT: Partial<Record<AgentLook, SessionState>> = { waiting: 'waiting_approval', stopped: 'error' }

export function PartyName({ party, className = '', testId }: { party: MailParty; className?: string; testId?: string }) {
  const own = (s: AppState) => (party.sessionId === null ? undefined : s.sessions[party.sessionId])
  const look = useStore((s) => sessionLook(own(s) ?? { state: party.state, lastSeq: 0, lastReadSeq: 0 }))
  const stopped = useStore((s) => {
    const session = own(s)
    const stop = session && turnStop(session)
    return stop ? turnStopLabel(stop, Date.now()) : undefined
  })
  const dot = DOT[look]
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`} data-testid={testId}>
      {dot && <StateDot state={dot} label={look === 'stopped' ? stopped : undefined} />}
      <span className="truncate">{partyName(party)}</span>
    </span>
  )
}
