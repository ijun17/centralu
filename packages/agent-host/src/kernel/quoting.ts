import { oneLineText } from '@cc/protocol'

/* How Centralu quotes what another party wrote: plain text, no mailbox in it */

/** Every line of `text` behind `> `, whatever its line breaks (U+2028 and U+2029 included), so none can start a line of its own */
export const quoted = (text: string): string =>
  text
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join('\n')

/** The first line of a text on one line, cut at `max`: how a message or a call is quoted in a notice, a card or a record */
export function firstLineOf(text: string, max = Infinity): string {
  return oneLineText(text.split(/\r\n|[\n\r]/)[0] ?? '', max)
}
