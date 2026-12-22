import { dayKey, formatDayLong } from '../../../app/format.js'
import type { ChatItem } from '../../../store/store.js'

export type BubblePart = 'solo' | 'first' | 'mid' | 'last'

function inBubble(item: ChatItem | undefined): boolean {
  return item?.kind === 'assistant'
}

export function joinsNext(part: BubblePart | null): boolean {
  return part === 'first' || part === 'mid'
}

export function bubbleOf(chat: readonly ChatItem[], i: number): BubblePart | null {
  if (!inBubble(chat[i])) return null
  const before = inBubble(chat[i - 1])
  const after = inBubble(chat[i + 1])
  return before ? (after ? 'mid' : 'last') : after ? 'first' : 'solo'
}

export function answerEnds(chat: readonly ChatItem[]): Set<number> {
  const ends = new Set<number>()
  let seen = false
  for (let i = chat.length - 1; i >= 0; i--) {
    const item = chat[i]!
    if (item.kind === 'user') seen = false
    else if (inBubble(item) && !seen) {
      ends.add(i)
      seen = true
    }
  }
  return ends
}

export function finishedAnswers(chat: readonly ChatItem[], running: boolean): Set<number> {
  const ends = answerEnds(chat)
  const [last] = ends
  if (running && last !== undefined && !chat.slice(last).some((item) => item.kind === 'user')) ends.delete(last)
  return ends
}

export function lastAnswer(chat: readonly ChatItem[]): readonly ChatItem[] {
  let end = chat.length - 1
  while (end >= 0 && !inBubble(chat[end])) {
    if (chat[end]?.kind === 'user') return []
    end--
  }
  let start = end
  while (start > 0 && inBubble(chat[start - 1])) start--
  return end < 0 ? [] : chat.slice(start, end + 1)
}

export function dayBreaks(chat: readonly ChatItem[]): Map<number, string> {
  const at = new Map<number, string>()
  let last = ''
  chat.forEach((item, i) => {
    if (item.at === undefined) return
    const day = dayKey(item.at)
    if (day === last) return
    last = day
    at.set(i, formatDayLong(item.at))
  })
  return at
}

export function answerTexts(chat: readonly ChatItem[], end: number): string[] {
  const texts: string[] = []
  for (let i = end; i >= 0; i--) {
    const item = chat[i]
    if (!item || item.kind === 'user') break
    if (item.kind === 'assistant') texts.unshift(item.text)
  }
  return texts
}
