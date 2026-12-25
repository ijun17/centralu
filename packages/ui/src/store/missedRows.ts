import type { StoredMessage } from '@cc/protocol/client'
import type { AppState } from './state.js'
import type { HistoryGap } from './state/conversation.js'
import { gapBetween } from './historyGap.js'
import { HISTORY_PAGE, settle } from './historyPages.js'
import { omitKey } from './patch.js'
import type { ChatItem } from './transcript.js'

export const PAGE_OVERLAP = 20

let losses = 0

export function noteMissed(s: AppState, sessionIds: readonly string[]): Pick<AppState, 'missedAfter'> {
  const loss = ++losses
  const newest = (id: string) => s.chat[id]?.findLast((it) => it.storedSeq !== undefined)?.storedSeq ?? 0
  return { missedAfter: { ...s.missedAfter, ...Object.fromEntries(sessionIds.map((id) => [id, { after: s.missedAfter[id]?.after ?? newest(id), loss }])) } }
}

export function noteLeftBy(s: AppState, sessionId: string, rows: StoredMessage[], lossWhenAsked?: number): Pick<AppState, 'missedAfter'> {
  const note = s.missedAfter[sessionId]
  if (!note || note.loss === lossWhenAsked) return { missedAfter: omitKey(s.missedAfter, sessionId) }
  return { missedAfter: { ...s.missedAfter, [sessionId]: { ...note, after: Math.max(note.after, rows.at(-1)?.seq ?? 0) } } }
}

export function keptAbove(have: ChatItem[], held: AppState['history'][string] | undefined, rows: StoredMessage[], missedAfter: number | undefined): { kept: ChatItem[]; gap?: HistoryGap | undefined } {
  const first = rows[0]?.seq
  if (!held || held.opening || first === undefined || held.oldestSeq >= first) return { kept: [] }
  if (missedAfter === undefined && !have.some((it) => (it.storedSeq ?? 0) >= first)) return { kept: [] }
  const above = have.filter((it) => it.storedSeq !== undefined && it.storedSeq >= held.oldestSeq && it.storedSeq < first)
  if (missedAfter === undefined || first <= missedAfter + 1) return { kept: above, gap: held.gap && gapBetween(held.gap.after, Math.min(held.gap.before, first)) }
  const last = held.gap?.after ?? missedAfter
  return { kept: above.filter((it) => (it.storedSeq ?? 0) <= last), gap: gapBetween(last, first) }
}

export function completedBy(have: ChatItem[], read: ChatItem[]): ChatItem[] {
  const rows = new Map(read.map((it) => [it.storedSeq, it]))
  return have.map((it) => {
    const row = rows.get(it.storedSeq)
    return row ? settle(it, row) : it
  })
}

export function pageOf(read: StoredMessage[], readItems: ChatItem[], { before = Infinity, rows = HISTORY_PAGE } = {}) {
  const msgs = read.filter((m) => m.seq < before).slice(-rows)
  const inPage = new Set<number | undefined>(msgs.map((m) => m.seq))
  return { msgs, items: readItems.filter((it) => inPage.has(it.storedSeq)) }
}
