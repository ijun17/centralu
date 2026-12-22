import type { MailParty } from '@cc/protocol/client'
import { listedState, partyLive, partyName } from '@cc/core'
import { StateDot } from '../../components/primitives.jsx'
import { useStore } from '../../store/store.js'

export function PartyName({ party, className = '' }: { party: MailParty; className?: string }) {
  const live = useStore((s) => {
    const own = party.sessionId === null ? undefined : s.sessions[party.sessionId]
    return own ? listedState(own) : null
  })
  const state = partyLive(party, live)
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`}>
      {state && <StateDot state={state} />}
      <span className="truncate">{partyName(party)}</span>
    </span>
  )
}
