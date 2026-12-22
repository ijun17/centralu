import { type MailDelivered } from '@cc/protocol'

export function deliveryLine(messages: number, relations: ReadonlySet<string>): string {
  const parties = [...relations]
  const from = parties.length > 1 ? `${parties.slice(0, -1).join(', ')} and ${parties.at(-1)}` : (parties[0] ?? '')
  return `${messages} ${messages === 1 ? 'message' : 'messages'} from ${from}`
}

export type SentLine = { text: string; sent: true; mail: MailDelivered[] }
export function sentLine(mailId: string): SentLine {
  return { text: 'Sent a mail', sent: true, mail: [{ messageId: mailId }] }
}

export type ListedMail = MailDelivered & { relation: string }

export function mailLine(listed: readonly ListedMail[]): { line: string; mail: MailDelivered[] } {
  return {
    line: listed.length === 0 ? '' : deliveryLine(listed.length, new Set(listed.map((l) => l.relation))),
    mail: listed.map(({ messageId }) => ({ messageId })),
  }
}
