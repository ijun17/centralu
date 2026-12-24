import type { MailParty } from '@cc/protocol/client'

export function partyName(p: Pick<MailParty, 'kind' | 'name' | 'address'>): string {
  switch (p.kind) {
    case 'person':
      return 'You'
    case 'centralu':
      return 'Centralu'
    case 'session':
      return p.name ?? 'A session that is gone'
    case 'app':
      return p.name ?? 'A mini app'
    default:
      return p.name ?? p.address
  }
}

type Named = Readonly<Record<string, { name: string }>>

export function partyOnComputer(p: MailParty, machines: Named, ownName: string | null): { name: string; computer: string | null } {
  const whole = partyName(p)
  if (p.kind !== 'session' || p.name === null) return { name: whole, computer: null }
  const machine = Object.entries(machines).find(([id]) => p.sessionId?.startsWith(`${id}.`))?.[1].name
  if (machine && whole.endsWith(` on ${machine}`)) return { name: whole.slice(0, -` on ${machine}`.length), computer: machine }
  const afterOwn = ownName && whole.startsWith(`${ownName} on `) ? whole.slice(`${ownName} on `.length) : ''
  if (ownName && afterOwn && !afterOwn.includes(' on ')) return { name: ownName, computer: afterOwn }
  return { name: whole, computer: null }
}
