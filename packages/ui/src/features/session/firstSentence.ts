import { plainLines } from '@cc/protocol/client'

const LINE_MAX = 300
const SENTENCE_END = /[.!?…]["'”’)]*(?=\s+(?!\p{Ll}))|[。！？]/u

export function firstSentence(body: string): string {
  const line = plainLines(body, 1, LINE_MAX)
  const end = SENTENCE_END.exec(line)
  return end ? line.slice(0, end.index + end[0].length) : line
}
