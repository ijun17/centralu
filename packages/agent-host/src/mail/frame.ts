import { oneLineText, type MailDelivered } from '@cc/protocol'

/* The words Centralu puts around what another party wrote, where a session reads it */

/** The line a conversation keeps of a delivery: how many, from whom, in Centralu's words only; the window draws the mail icon (#2332) */
export function deliveryLine(messages: number, relations: ReadonlySet<string>): string {
  const parties = [...relations]
  const from = parties.length > 1 ? `${parties.slice(0, -1).join(', ')} and ${parties.at(-1)}` : (parties[0] ?? '')
  return `${messages} ${messages === 1 ? 'message' : 'messages'} from ${from}`
}

/**
 * The line a sender's conversation keeps of its mail to the person (docs/plans/mail-kinds.md §4): its first line, and the whole body as the
 * line's `summary`, which a window draws open with no read of the mail; an older window shows the folded line, opening to the mail by id
 */
export type PersonLine = { text: string; summary: string; mail: MailDelivered[] }
export function personLine(mailId: string, body: string): PersonLine {
  return { text: `To the person: ${quotedFirstLine({ body })}`, summary: body, mail: [{ messageId: mailId }] }
}

/** A mail's first line with words, quoted and cut to a line's length: how a text names a mail beside its id */
export const quotedFirstLine = (m: { body: string }): string => JSON.stringify(oneLineText(m.body.split('\n').find((l) => l.trim()) ?? '', 100))

/** A mail a delivery gives, with who it is from in the line's words (`deliveryLine`) */
export type ListedMail = MailDelivered & { relation: string }

/** A delivery's line and the messages it opens to, from one list so the two never differ (#2333); `leaveOut`: a delegated task, shown as its sender's message */
export function mailLine(listed: readonly ListedMail[], leaveOut?: string): { line: string; mail: MailDelivered[] } {
  const rest = listed.filter((l) => l.messageId !== leaveOut)
  return {
    line: rest.length === 0 ? '' : deliveryLine(rest.length, new Set(rest.map((l) => l.relation))),
    mail: rest.map(({ messageId }) => ({ messageId })),
  }
}
