import { type MailDelivered } from '@cc/protocol'
import { CENTRALU, isPerson, senderKind } from '../kernel/address.js'

export function deliveryLine(messages: number, relations: ReadonlySet<string>): string {
  const parties = [...relations]
  const from = parties.length > 1 ? `${parties.slice(0, -1).join(', ')} and ${parties.at(-1)}` : (parties[0] ?? '')
  return `${messages} ${messages === 1 ? 'message' : 'messages'} from ${from}`
}

export type NotedLine = { text: string; sent?: true; mail: MailDelivered[] }
export function sentLine(mailId: string): NotedLine {
  return { text: 'Sent a mail', sent: true, mail: [{ messageId: mailId }] }
}

export function relationOf(sender: string): string {
  if (sender === CENTRALU) return 'Centralu'
  if (isPerson(sender)) return 'the person'
  return senderKind(sender) === 'app' ? 'a mini app' : 'a session'
}

export type ListedMail = MailDelivered & { relation: string }

export function mailLine(listed: readonly ListedMail[]): { line: string; mail: MailDelivered[] } {
  return {
    line: listed.length === 0 ? '' : deliveryLine(listed.length, new Set(listed.map((l) => l.relation))),
    mail: listed.map(({ messageId }) => ({ messageId })),
  }
}
