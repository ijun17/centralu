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
