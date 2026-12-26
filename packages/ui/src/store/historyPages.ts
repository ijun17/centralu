import type { StoredMessage } from '@cc/protocol/client'
import type { AppState, SubagentSteps } from './state.js'
import type { Stretch } from './state/conversation.js'
import { inlineViewsFromHistory, mergeInlineHistory } from './apps.js'
import { cutBelow, holdsRow } from './heldRows.js'
import { withAnswers, type Peeks } from './mailPeeks.js'
import { withHeardAside } from './heardAside.js'
import { foldable, nextChatKey, streamedAs, type ChatItem, type FoldFacts } from './transcript.js'

export function mergeBySeq<T extends { seq: number }>(...lists: readonly (readonly T[])[]): T[] {
  return [...new Map(lists.flat().map((r) => [r.seq, r] as const)).values()].sort((a, b) => a.seq - b.seq)
}

export const HISTORY_PAGE = 100
export const PAGE_OVERLAP = 20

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

export function placeRows(have: ChatItem[], rows: ChatItem[]): ChatItem[] {
  const onHand = new Set(have.map((it) => it.storedSeq))
  const fresh = rekeyAgainst(rows.filter((it) => !onHand.has(it.storedSeq)), new Set(have.map((it) => it.seq)))
  let next = 0
  const placed = have.flatMap((it) => {
    const from = next
    while (it.storedSeq !== undefined && (fresh[next]?.storedSeq ?? Infinity) < it.storedSeq) next++
    return [...fresh.slice(from, next), it]
  })
  return [...placed, ...fresh.slice(next)]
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
  return { msgs, items: readItems.filter((it) => inPage.has(it.storedSeq)), readItems }
}

export const pageReach = (msgs: readonly StoredMessage[]): Stretch => ({ from: msgs.length < HISTORY_PAGE ? 1 : (msgs[0]?.seq ?? 1), to: msgs.at(-1)?.seq ?? 0 })

export function withRead(have: ChatItem[], { msgs, items, readItems }: ReturnType<typeof pageOf>): ChatItem[] {
  const first = msgs[0]?.seq ?? 0
  return placeRows(mergePage(have, items, msgs), completedBy(have.filter((it) => (it.storedSeq ?? first) < first), readItems))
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
): Pick<AppState, 'held' | 'subagentSteps'> & Partial<Pick<AppState, 'askBefore'>> {
  const before = s.askBefore[sessionId]
  const held = s.held[sessionId] ?? []
  const from = held.find((h) => h.to >= trimmed.oldestSeq)?.from ?? 0
  const row = trimmed.cut.findLast((i) => i.kind === 'user' && (i.storedSeq ?? 0) >= from) ?? (before?.beforeSeq === from ? before.row : null)
  return {
    held: { ...s.held, [sessionId]: cutBelow(held, trimmed.oldestSeq) },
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

export const withPage = (s: AppState, sessionId: string, chat: ChatItem[], page: { msgs: StoredMessage[]; mails: Peeks }, held: readonly Stretch[]) => ({
  ...withHeardAside(s, sessionId, chat.filter((it) => it.storedSeq === undefined || holdsRow(held, it.storedSeq))),
  mailPeeks: withAnswers(s.mailPeeks, page.mails),
  inlineViews: mergeInlineHistory(s.inlineViews, sessionId, inlineViewsFromHistory(page.msgs)),
  held: { ...s.held, [sessionId]: held },
})
