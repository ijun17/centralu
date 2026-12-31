import type { MailItem } from '@cc/protocol/client'

export function mailPane(m: Pick<MailItem, 'sender' | 'to' | 'needsReply'>): { sessionId: string | null; reply: boolean; waits: boolean } {
  const toPerson = m.to.kind === 'person'
  return { sessionId: (toPerson ? m.sender : m.to).sessionId, reply: toPerson && !m.sender.kind.startsWith('centralu'), waits: toPerson && m.needsReply }
}
