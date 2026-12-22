import { turnStop, type AgentLook, type MailParty, type SessionState } from '@cc/protocol/client'
import { partyName, sessionLook } from '@cc/core'
import { StateDot, turnStopLabel } from '../../components/primitives.jsx'
import { useStore } from '../../store/store.js'

const DOT: Partial<Record<AgentLook, SessionState>> = { waiting: 'waiting_approval', working: 'working', stopped: 'error' }

export function PartyName({ party, className = '' }: { party: MailParty; className?: string }) {
  const own = useStore((s) => (party.sessionId === null ? undefined : s.sessions[party.sessionId]))
  const look = sessionLook(own ?? { state: party.state, lastSeq: 0, lastReadSeq: 0 })
  const dot = DOT[look]
  const stop = own && look === 'stopped' ? turnStop(own) : null
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`}>
      {dot && <StateDot state={dot} label={stop ? turnStopLabel(stop, Date.now()) : undefined} />}
      <span className="truncate">{partyName(party)}</span>
    </span>
  )
}
