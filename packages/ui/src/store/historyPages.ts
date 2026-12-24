import type { StoredMessage } from '@cc/protocol/client'
import type { AppState, SubagentSteps } from './state.js'
import type { HistoryGap } from './state/conversation.js'
import { inlineViewsFromHistory, mergeInlineHistory } from './apps.js'
import { withAnswers, type Peeks } from './mailPeeks.js'
import { foldable, isPendingSend, nextChatKey, type ChatItem, type FoldFacts } from './transcript.js'

export function mergeBySeq<T extends { seq: number }>(...lists: readonly (readonly T[])[]): T[] {
  return [...new Map(lists.flat().map((r) => [r.seq, r] as const)).values()].sort((a, b) => a.seq - b.seq)
}

export const HISTORY_PAGE = 100

function rekeyAgainst(incoming: ChatItem[], taken: Set<number>): ChatItem[] {
  return incoming.map((it) => (taken.has(it.seq) ? { ...it, seq: nextChatKey() } : it))
}

function settle(live: ChatItem, row: ChatItem): ChatItem {
  if ((live.kind === 'assistant' || live.kind === 'reasoning') && row.kind === live.kind && live.text.startsWith(row.text)) {
    return live
  }
  return {
    ...live,
    ...row,
    seq: live.seq,
    ...(live.kind === 'user' && live.pending ? { pending: false } : {}),
  } as ChatItem
}

function sameLine(live: ChatItem, row: ChatItem): boolean {
  if (live.kind === 'user' && row.kind === 'user') return isPendingSend(live, row)
  if (live.kind === 'mark' && row.kind === 'mark') return live.text === row.text
  return false
}

export function mergePage(have: ChatItem[], page: ChatItem[], rows: StoredMessage[]): ChatItem[] {
  if (rows.length === 0) return have
  const first = rows[0]!.seq
  const last = rows[rows.length - 1]!.seq
  const at = new Map<number, number>()
  page.forEach((p, i) => {
    if (p.storedSeq !== undefined) at.set(p.storedSeq, i)
  })
  const out = [...page]
  const adopted = new Set<number>()
  const approvals: ChatItem[] = []

  let cut = -1
  have.forEach((it, i) => {
    if (it.storedSeq !== undefined && it.storedSeq <= last) cut = i
  })
  for (const it of have.slice(0, cut + 1)) {
    const n = it.storedSeq
    if (n === undefined || n < first) continue
    const i = at.get(n)
    if (i !== undefined) {
      if (!adopted.has(i)) out[i] = settle(it, page[i]!)
      adopted.add(i)
    } else if (it.kind === 'approval') approvals.push(it)
  }

  const tail: ChatItem[] = []
  let from = adopted.size ? Math.max(...adopted) + 1 : 0
  let head = true
  for (const it of have.slice(cut + 1)) {
    if (it.storedSeq !== undefined) head = false
    if (head) {
      let i = from
      while (i < page.length && (adopted.has(i) || !sameLine(it, page[i]!))) i++
      if (i < page.length) {
        out[i] = settle(it, page[i]!)
        adopted.add(i)
        from = i + 1
        continue
      }
    }
    tail.push(it)
  }

  const screen = new Set([...[...adopted].map((i) => out[i]!.seq), ...approvals.map((a) => a.seq), ...tail.map((t) => t.seq)])
  out.forEach((it, i) => {
    if (!adopted.has(i)) out[i] = rekeyAgainst([it], screen)[0]!
  })

  const body: ChatItem[] = []
  for (const it of out) {
    while (approvals.length && it.storedSeq !== undefined && approvals[0]!.storedSeq! < it.storedSeq) body.push(approvals.shift()!)
    body.push(it)
  }
  return [...body, ...approvals, ...tail]
}

export const gapBetween = (after: number, before: number): HistoryGap | undefined => (before > after + 1 ? { after, before } : undefined)

function gapIndex(chat: readonly ChatItem[], gap: HistoryGap): number {
  const at = chat.findIndex((it) => it.storedSeq !== undefined && it.storedSeq >= gap.before)
  return at < 0 ? chat.length : at
}

export const GAP_ROW: ChatItem = { kind: 'mark', seq: -1, text: '', mark: 'notice' }

export function withGapRow(chat: ChatItem[], gap: HistoryGap | undefined): ChatItem[] {
  const at = gap ? gapIndex(chat, gap) : 0
  return at > 0 && at < chat.length ? [...chat.slice(0, at), GAP_ROW, ...chat.slice(at)] : chat
}

export const newestStretch = (chat: ChatItem[], gap: HistoryGap | undefined): ChatItem[] => (gap ? chat.slice(gapIndex(chat, gap)) : chat)

export function prependPage(have: ChatItem[], older: ChatItem[], gap?: HistoryGap): ChatItem[] {
  const held = new Set(have.flatMap((it) => (it.storedSeq === undefined ? [] : [it.storedSeq])))
  const fresh = older.filter((it) => it.storedSeq === undefined || !held.has(it.storedSeq))
  const at = gap ? gapIndex(have, gap) : 0
  return [...have.slice(0, at), ...rekeyAgainst(fresh, new Set(have.map((it) => it.seq))), ...have.slice(at)]
}

export function readBack(have: ChatItem[], held: AppState['history'][string] | undefined, rows: StoredMessage[]): ChatItem[] {
  const first = rows[0]?.seq
  if (!held || first === undefined || held.oldestSeq >= first) return []
  if (!have.some((it) => it.storedSeq !== undefined && it.storedSeq >= first)) return []
  return have.filter((it) => it.storedSeq !== undefined && it.storedSeq >= held.oldestSeq && it.storedSeq < first)
}

export function startsAfter(held: AppState['history'][string] | undefined, rows: StoredMessage[]): boolean {
  const last = rows.at(-1)
  return !!held && !!last && held.oldestSeq > last.seq + 1
}

type HeldRows = { keep: number; cutAbove: number; counts?: (item: ChatItem, next: ChatItem | undefined) => boolean }

export const LEFT_ROWS: HeldRows = { keep: 50, cutAbove: 50 }

export const OFFSCREEN_ROWS: HeldRows = { keep: 50, cutAbove: 100 }

export const shownRows = (facts: FoldFacts): HeldRows => ({
  keep: 100,
  cutAbove: 150,
  counts: (item, next) => !next || !foldable(item, facts) || !foldable(next, facts),
})

export function trimWindow(
  items: ChatItem[],
  { keep, cutAbove, counts }: HeldRows,
): { items: ChatItem[]; oldestSeq: number; cut: ChatItem[] } | null {
  let held = 0
  let top = 0
  for (let i = items.length - 1; i >= 0 && held <= cutAbove; i--) {
    const item = items[i]
    if (item && (!counts || counts(item, items[i + 1])) && ++held === keep) top = i
  }
  if (held <= cutAbove) return null
  while (top < items.length && items[top]!.storedSeq === undefined) top++
  const oldestSeq = items[top]?.storedSeq
  return oldestSeq === undefined ? null : { items: items.slice(top), oldestSeq, cut: items.slice(0, top) }
}

export function trimmedWindow(
  s: AppState,
  sessionId: string,
  trimmed: { oldestSeq: number; cut: ChatItem[] },
): Pick<AppState, 'history' | 'subagentSteps'> & Partial<Pick<AppState, 'askBefore'>> {
  const before = s.askBefore[sessionId]
  const cur = s.history[sessionId]
  const gapCut = cur?.gap && cur.gap.before <= trimmed.oldestSeq ? cur.gap : undefined
  const row = newestStretch(trimmed.cut, gapCut).findLast((i) => i.kind === 'user') ?? (before?.beforeSeq === (gapCut?.before ?? cur?.oldestSeq) ? before?.row : null)
  return {
    history: { ...s.history, [sessionId]: { oldestSeq: trimmed.oldestSeq, more: trimmed.oldestSeq > 1, loading: false, gap: gapCut ? undefined : cur?.gap } },
    subagentSteps: withoutClosedSteps(s.subagentSteps, sessionId),
    ...(row ? { askBefore: { ...s.askBefore, [sessionId]: { beforeSeq: trimmed.oldestSeq, row } } } : {}),
  }
}

function withoutClosedSteps(all: AppState['subagentSteps'], sessionId: string): AppState['subagentSteps'] {
  const mine = all[sessionId]
  if (!mine || Object.values(mine).every((c) => c.open)) return all
  const kept: Record<string, SubagentSteps> = {}
  for (const [callId, c] of Object.entries(mine)) if (c.open) kept[callId] = c
  return { ...all, [sessionId]: kept }
}

export const SUBAGENT_STEPS_UNREAD: SubagentSteps = { open: false, rows: [], more: false, loading: false, error: null }

export function putSubagentSteps(
  all: AppState['subagentSteps'],
  sessionId: string,
  callId: string,
  next: SubagentSteps,
): Pick<AppState, 'subagentSteps'> {
  return { subagentSteps: { ...all, [sessionId]: { ...all[sessionId], [callId]: next } } }
}

type Cursor = AppState['history'][string]

export const pageCursor = (msgs: readonly StoredMessage[], oldestSeq = 0): Cursor => ({
  oldestSeq: msgs[0]?.seq ?? oldestSeq,
  more: msgs.length >= HISTORY_PAGE,
  loading: false,
})

export const withPage = (s: AppState, sessionId: string, chat: ChatItem[], page: { msgs: StoredMessage[]; mails: Peeks }, cursor: Cursor) => ({
  chat: { ...s.chat, [sessionId]: chat },
  mailPeeks: withAnswers(s.mailPeeks, page.mails),
  inlineViews: mergeInlineHistory(s.inlineViews, sessionId, inlineViewsFromHistory(page.msgs)),
  history: { ...s.history, [sessionId]: cursor },
})
