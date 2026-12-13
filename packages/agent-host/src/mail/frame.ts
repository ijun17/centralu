import { type MailDelivered } from '@cc/protocol'
import { firstLineOf } from '../kernel/quoting.js'

export function deliveryLine(messages: number, relations: ReadonlySet<string>): string {
  const parties = [...relations]
  const from = parties.length > 1 ? `${parties.slice(0, -1).join(', ')} and ${parties.at(-1)}` : (parties[0] ?? '')
  return `${messages} ${messages === 1 ? 'message' : 'messages'} from ${from}`
}

export type PersonLine = { text: string; summary: string; mail: MailDelivered[] }
export function personLine(mailId: string, body: string): PersonLine {
  return { text: `To the person: ${JSON.stringify(firstLineOf(body.trimStart(), 100))}`, summary: body, mail: [{ messageId: mailId }] }
}

export type ListedMail = MailDelivered & { relation: string }

export function mailLine(listed: readonly ListedMail[]): { line: string; mail: MailDelivered[] } {
  return {
    line: listed.length === 0 ? '' : deliveryLine(listed.length, new Set(listed.map((l) => l.relation))),
    mail: listed.map(({ messageId }) => ({ messageId })),
  }
}
