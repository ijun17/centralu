import type { StoredMessage } from '@cc/protocol/client'
import type { AppState, SubagentSteps } from './state.js'
import type { HistoryGap } from './state/conversation.js'
import { inlineViewsFromHistory, mergeInlineHistory } from './apps.js'
import { gapIndex, newestStretch } from './historyGap.js'
import { withAnswers, type Peeks } from './mailPeeks.js'
import { withHeardAside } from './heardAside.js'
import { foldable, nextChatKey, streamedAs, type ChatItem, type FoldFacts } from './transcript.js'

export function mergeBySeq<T extends { seq: number }>(...lists: readonly (readonly T[])[]): T[] {
  return [...new Map(lists.flat().map((r) => [r.seq, r] as const)).values()].sort((a, b) => a.seq - b.seq)
}

export const HISTORY_PAGE = 100

function rekeyAgainst(incoming: ChatItem[], taken: Set<number>): ChatItem[] {
  return incoming.map((it) => (taken.has(it.seq) ? { ...it, seq: nextChatKey() } : it))
}

export function settle(live: ChatItem, row: ChatItem): ChatItem {
  const streamed = streamedAs(live, row)
  if (streamed === live) return live
  return {
    ...live,
    ...row,
    ...streamed,
    seq: live.seq,
    ...(live.kind === 'user' && live.pending ? { pending: false } : {}),
  } as ChatItem
}

const isUnsure = (it: ChatItem): boolean => it.kind === 'user' && !!it.pending

function sameLine(live: ChatItem, row: ChatItem): boolean {
  if (live.kind === 'user' && row.kind === 'user') return live.inputId !== undefined && live.inputId === row.inputId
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
  const onHand = new Set(have.map((it) => it.storedSeq))
  const tail: ChatItem[] = []
  let below = 0
  for (const it of have.slice(0, cut + 1)) {
    if (isUnsure(it)) {
      const row = page.find((r, at) => at >= below && !adopted.has(at) && !onHand.has(r.storedSeq) && sameLine(it, r))
      if (!row) tail.push(it)
      else {
        const i = page.indexOf(row)
        out[i] = settle(it, row)
        adopted.add(i)
        below = i + 1
      }
      continue
    }
    const n = it.storedSeq
    if (n === undefined || n < first) continue
    const i = at.get(n)
    if (i !== undefined) {
      if (!adopted.has(i)) out[i] = settle(it, page[i]!)
      adopted.add(i)
      below = i + 1
    } else if (it.kind === 'approval') approvals.push(it)
  }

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

export function prependPage(have: ChatItem[], older: ChatItem[], gap?: HistoryGap): ChatItem[] {
  const held = new Set(have.flatMap((it) => (it.storedSeq === undefined ? [] : [it.storedSeq])))
  const fresh = older.filter((it) => it.storedSeq === undefined || !held.has(it.storedSeq))
  const at = gap ? gapIndex(have, gap) : 0
  return [...have.slice(0, at), ...rekeyAgainst(fresh, new Set(have.map((it) => it.seq))), ...have.slice(at)]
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
  if (items.slice(0, top).some(isUnsure)) return null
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
  more: msgs.length >= HISTORY_PAGE && msgs[0]?.seq !== 1,
  loading: false,
})

export const withPage = (s: AppState, sessionId: string, chat: ChatItem[], page: { msgs: StoredMessage[]; mails: Peeks }, cursor: Cursor) => ({
  ...withHeardAside(s, sessionId, chat),
  mailPeeks: withAnswers(s.mailPeeks, page.mails),
  inlineViews: mergeInlineHistory(s.inlineViews, sessionId, inlineViewsFromHistory(page.msgs)),
  history: { ...s.history, [sessionId]: cursor },
})
