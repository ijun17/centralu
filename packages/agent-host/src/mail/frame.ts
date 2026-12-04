import type { MailDelivered } from '@cc/protocol'

/* The words Centralu puts around what another party wrote, where a session reads it */

/** Every line of `text` behind `> `, whatever its line breaks (U+2028 and U+2029 included), so none can start a line of its own */
export const quoted = (text: string): string =>
  text
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join('\n')

/** The line a conversation keeps of a delivery: how many, from whom, in Centralu's words only; the window draws the mail icon (#2332) */
export function deliveryLine(messages: number, relations: ReadonlySet<string>): string {
  const parties = [...relations]
  const from = parties.length > 1 ? `${parties.slice(0, -1).join(', ')} and ${parties.at(-1)}` : (parties[0] ?? '')
  return `${messages} ${messages === 1 ? 'message' : 'messages'} from ${from}`
}

/** A message a delivery gives, with its chain and who it is from in the line's words (`deliveryLine`) */
export type ListedMail = MailDelivered & { relation: string }

/** A delivery's line and the messages it opens to, from one list so the two never differ (#2333); `leaveOut`: a delegated task, shown as its sender's message */
export function mailLine(listed: readonly ListedMail[], leaveOut?: string): { line: string; mail: MailDelivered[] } {
  const rest = listed.filter((l) => l.messageId !== leaveOut)
  return {
    line: rest.length === 0 ? '' : deliveryLine(rest.length, new Set(rest.map((l) => l.relation))),
    mail: rest.map(({ threadId, messageId }) => ({ threadId, messageId })),
  }
}
