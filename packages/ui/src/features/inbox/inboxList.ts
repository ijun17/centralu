import { waitedAt, waitsOnAnswer, type InboxItem } from '@cc/core'
import { chainRoot, inboxListing, type Interruption, type MailItem, type MailOpened, type SessionState } from '@cc/protocol/client'

export type WaitingRow = { kind: 'session'; item: InboxItem } | { kind: 'mail'; mail: MailItem }

export function doneable(it: { state: SessionState; interruption?: Interruption | null }): boolean {
  return it.state === 'error' || inboxListing(it) === 'unread'
}

export const doneByKey = (row: WaitingRow | undefined): InboxItem | undefined => (row?.kind === 'session' && doneable(row.item) ? row.item : undefined)

export const rowKeyOf = (row: WaitingRow): string => (row.kind === 'session' ? row.item.id : `mail:${row.mail.id}`)

export type InboxCursor = { key: string | null; row: number }

export const CURSOR_START: InboxCursor = { key: null, row: 0 }

export function settleCursor(keys: readonly string[], at: InboxCursor, open: boolean): InboxCursor {
  const first = keys[0]
  if (!open || first === undefined) return at.key === null && at.row === 0 ? at : CURSOR_START
  const found = at.key === null ? -1 : keys.indexOf(at.key)
  const row = found >= 0 ? found : Math.min(at.row, keys.length - 1)
  const key = keys[row] ?? first
  return key === at.key && row === at.row ? at : { key, row }
}

export const answersRow = (row: WaitingRow): boolean => row.kind === 'mail' || waitsOnAnswer(row.item)

const rowAt = (row: WaitingRow): number => (row.kind === 'mail' ? row.mail.createdAt : waitedAt(row.item))

export function arrangeInbox(items: readonly InboxItem[], mail: { waiting: readonly MailItem[] } | null): WaitingRow[] {
  const rows: WaitingRow[] = [...(mail?.waiting ?? []).map((m) => ({ kind: 'mail', mail: m }) as const), ...items.map((item) => ({ kind: 'session', item }) as const)]
  const newest = (a: WaitingRow, b: WaitingRow) => rowAt(b) - rowAt(a)
  return [...rows.filter(answersRow).sort(newest), ...rows.filter((r) => !answersRow(r)).sort(newest)]
}

export function mailPane(m: Pick<MailItem, 'sender' | 'to' | 'needsReply'>): { sessionId: string | null; reply: boolean; waits: boolean } {
  const toPerson = m.to.kind === 'person'
  return { sessionId: (toPerson ? m.sender : m.to).sessionId, reply: toPerson && m.sender.kind !== 'centralu', waits: toPerson && m.needsReply }
}

export type PaneShows = { kind: 'session'; id: string } | { kind: 'mail'; mail: MailItem; thread: readonly MailItem[] }

export type ChainRow = { latest: MailItem; size: number; unread: boolean; waits: MailItem | null }

export function mailChains(feed: readonly MailItem[], waiting: readonly MailItem[] = []): ChainRow[] {
  const waits = new Map<string, MailItem>()
  for (const w of waiting) if (!waits.has(chainRoot(w))) waits.set(chainRoot(w), w)
  const rows = new Map<string, ChainRow & { loaded: number }>()
  for (const m of feed) {
    const root = chainRoot(m)
    const row = rows.get(root) ?? { latest: m, size: 0, unread: false, waits: waits.get(root) ?? null, loaded: 0 }
    row.loaded += 1
    row.size = Math.max(row.size, m.chainSize, row.loaded)
    row.unread ||= m.unread
    if (row.waits === null && m.needsReply && m.to.kind === 'person') row.waits = m
    rows.set(root, row)
  }
  return [...rows.values()].map(({ loaded: _loaded, ...row }) => row)
}

export const hasSession = (it: InboxItem): boolean => !it.proposal && !it.arrival

export const rowOfMail = (rows: readonly WaitingRow[], id: string): number => rows.findIndex((r) => r.kind === 'mail' && r.mail.id === id)

export const openedLeft = (openedId: string | undefined, fromList: string | null, rows: readonly WaitingRow[]): boolean =>
  openedId !== undefined && openedId === fromList && rowOfMail(rows, openedId) < 0

export function paneShows(opened: MailOpened | null, wide: boolean, row: WaitingRow | undefined, cover: string | null): PaneShows | null {
  if (opened) return { kind: 'mail', mail: opened.mail, thread: opened.chain.length > 0 ? opened.chain : [opened.mail, ...opened.replies] }
  if (!wide) return cover === null ? null : { kind: 'session', id: cover }
  if (row?.kind === 'mail') return { kind: 'mail', mail: row.mail, thread: [row.mail] }
  return row && hasSession(row.item) ? { kind: 'session', id: row.item.id } : null
}

export function keyMailOf(shown: PaneShows | null): MailItem | null {
  return shown?.kind === 'mail' && shown.mail.needsReply ? shown.mail : null
}
