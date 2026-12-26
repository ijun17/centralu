import type { AppState } from './state.js'
import type { HistoryGap, MissingPlace } from './state/conversation.js'
import type { ChatItem } from './transcript.js'

export function missingAt(s: Pick<AppState, 'held' | 'history'>, sessionId: string, place: MissingPlace): HistoryGap | undefined {
  const [first, second] = s.history[sessionId] ? (s.held[sessionId] ?? []) : []
  if (place === 'gap') return first && second && { after: first.to, before: second.from }
  return first && first.from > 1 ? { after: 0, before: first.from } : undefined
}

function gapIndex(chat: readonly ChatItem[], gap: HistoryGap): number {
  const at = chat.findIndex((it) => it.storedSeq !== undefined && it.storedSeq >= gap.before)
  return at < 0 ? chat.length : at
}

export const GAP_ROW: ChatItem = { kind: 'mark', seq: -1, text: '', mark: 'notice' }

export function withGapRow(chat: ChatItem[], gap: HistoryGap | undefined): ChatItem[] {
  const at = gap ? gapIndex(chat, gap) : 0
  return at > 0 && at < chat.length ? [...chat.slice(0, at), GAP_ROW, ...chat.slice(at)] : chat
}
