import { oneLineText } from '@cc/protocol'

export const quoted = (text: string): string =>
  text
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join('\n')

export function firstLineOf(text: string, max = Infinity): string {
  return oneLineText(text.split(/\r\n|[\n\r]/)[0] ?? '', max)
}

export const num = (n: number) => n.toLocaleString('en-US')

export function cutBeforePair(s: string, n: number): string {
  const last = s.charCodeAt(n - 1)
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n)
}

export function textHead(text: string, max: number, how = ''): string {
  if (text.length <= max) return text
  const end = cutBeforePair(text, max).length
  return `${text.slice(0, end).trimEnd()}\n… (${num(text.length - end)} more characters cut${how})`
}
