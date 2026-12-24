import { linkedReportName, REPORT_FILE, writtenReports } from '@cc/protocol/client'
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

type Answer = { words: number[]; ended: boolean }

function opensTurnAfterWords(item: ChatItem): boolean {
  return item.kind === 'mark' && (item.mark === 'compaction' || (item.notice?.from === 'Centralu' && !item.notice.sent))
}

function runsOnInto(a: ChatItem | undefined, b: ChatItem): boolean {
  return a?.kind === 'assistant' && b.kind === 'assistant' && a.messageId !== undefined && a.messageId === b.messageId
}

function answersOf(chat: readonly ChatItem[]): Answer[] {
  const answers: Answer[] = []
  let open: Answer | undefined
  let before: ChatItem | undefined
  const begin = () => {
    open = { words: [], ended: false }
    answers.push(open)
    return open
  }
  const end = () => {
    if (open) open.ended = true
    open = undefined
  }
  chat.forEach((item, i) => {
    if (item.kind === 'mark') {
      if (inBubble(before) && opensTurnAfterWords(item)) end()
      return
    }
    const last = answers.at(-1)
    if (item.kind === 'user') {
      end()
      begin()
    } else if (last && runsOnInto(before, item)) {
      last.ended = false
      open = last
    }
    const answer = open ?? begin()
    if (inBubble(item)) answer.words.push(i)
    before = item
  })
  return answers
}

function answersShown(whole: readonly ChatItem[], shown: readonly ChatItem[]): Answer[] {
  const at = new Map<ChatItem | undefined, number>(shown.map((item, i) => [item, i]))
  return answersOf(whole).map(({ words, ended }) => ({ ended, words: words.flatMap((i) => at.get(whole[i]) ?? []) }))
}

export function answerEnds(whole: readonly ChatItem[], shown: readonly ChatItem[]): Set<number> {
  return new Set(answersShown(whole, shown).flatMap((a) => a.words.slice(-1)))
}

function saidBefore(chat: readonly ChatItem[], at: number): boolean {
  const last = chat.findLast((item) => item.kind !== 'mark')
  return inBubble(last) && last?.at !== undefined && last.at < at
}

const nameOf = (written: string): string => linkedReportName(written) ?? written

export function reportsNamed(written: readonly string[]): string[] {
  return [...new Set(written.map(nameOf))]
}

function bubbleEnd(chat: readonly ChatItem[], i: number): number {
  let end = i
  while (inBubble(chat[end + 1])) end++
  return end
}

export function reportLinks(whole: readonly ChatItem[], workingSince: number | null, shown: readonly ChatItem[]): Map<number, string[]> {
  const under = new Map<number, string[]>()
  for (const { words, ended } of answersShown(whole, shown)) {
    if (!ended && workingSince !== null && !saidBefore(whole, workingSince)) continue
    const reports = new Map<string, { last: number; written: Set<string> }>()
    for (const i of words) {
      const item = shown[i]
      if (item?.kind !== 'assistant' || !item.text.includes(REPORT_FILE)) continue
      for (const w of writtenReports(item.text)) {
        const written = reports.get(nameOf(w))?.written ?? new Set()
        reports.delete(nameOf(w))
        reports.set(nameOf(w), { last: i, written: written.add(w) })
      }
    }
    for (const { last, written } of reports.values()) {
      const bubble = bubbleEnd(shown, last)
      under.set(bubble, [...(under.get(bubble) ?? []), ...written])
    }
  }
  return under
}

export function lastAnswer(chat: readonly ChatItem[]): { rows: readonly ChatItem[]; from: number } {
  const end = answersOf(chat).at(-1)?.words.at(-1) ?? -1
  let from = Math.max(end, 0)
  while (from > 0 && inBubble(chat[from - 1])) from--
  return { rows: chat.slice(from, end + 1), from }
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
