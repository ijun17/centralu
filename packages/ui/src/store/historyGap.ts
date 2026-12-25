import type { HistoryGap } from './state/conversation.js'
import type { ChatItem } from './transcript.js'

export const gapBetween = (after: number, before: number): HistoryGap | undefined => (before > after + 1 ? { after, before } : undefined)

export function gapIndex(chat: readonly ChatItem[], gap: HistoryGap): number {
  const at = chat.findIndex((it) => it.storedSeq !== undefined && it.storedSeq >= gap.before)
  return at < 0 ? chat.length : at
}

export const GAP_ROW: ChatItem = { kind: 'mark', seq: -1, text: '', mark: 'notice' }

export function withGapRow(chat: ChatItem[], gap: HistoryGap | undefined): ChatItem[] {
  const at = gap ? gapIndex(chat, gap) : 0
  return at > 0 && at < chat.length ? [...chat.slice(0, at), GAP_ROW, ...chat.slice(at)] : chat
}

export const newestStretch = (chat: ChatItem[], gap: HistoryGap | undefined): ChatItem[] => (gap ? chat.slice(gapIndex(chat, gap)) : chat)
