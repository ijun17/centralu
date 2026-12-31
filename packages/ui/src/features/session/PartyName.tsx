import { turnStop, type AgentLook, type MailParty, type SessionState } from '@cc/protocol/client'
import { partyName, sessionLook } from '@cc/core'
import { StateDot, turnStopLabel } from '../../components/primitives.jsx'
import { sessionNameOf } from '../../store/names.js'
import { useStore, type AppState } from '../../store/store.js'

const DOT: Partial<Record<AgentLook, SessionState>> = { waiting: 'waiting_approval', stopped: 'error' }

const sessionOf = (s: AppState, party: MailParty) => (party.sessionId === null ? undefined : s.sessions[party.sessionId])

export const usePartyName = (party: MailParty): string =>
  useStore((s) => {
    const session = sessionOf(s, party)
    return session ? sessionNameOf(s.machines, session) : partyName(party)
  })

export function PartyName({ party, className = '', testId }: { party: MailParty; className?: string; testId?: string }) {
  const name = usePartyName(party)
  const look = useStore((s) => sessionLook(sessionOf(s, party) ?? { state: party.state }))
  const stopped = useStore((s) => {
    const session = sessionOf(s, party)
    const stop = session && turnStop(session)
    return stop ? turnStopLabel(stop, Date.now()) : undefined
  })
  const dot = DOT[look]
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`} data-testid={testId}>
      {dot && <StateDot state={dot} label={look === 'stopped' ? stopped : undefined} />}
      <span className="truncate">{name}</span>
    </span>
  )
}
