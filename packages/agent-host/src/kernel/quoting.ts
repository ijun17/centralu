import { oneLineText } from '@cc/protocol'

export const quoted = (text: string): string =>
  text
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join('\n')

export function firstLineOf(text: string, max = Infinity): string {
  return oneLineText(text.split(/\r\n|[\n\r]/)[0] ?? '', max)
}
