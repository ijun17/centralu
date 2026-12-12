import { waitedAt, waitsOnAnswer, type InboxItem } from '@cc/core'
import { chainRoot, type MailItem, type MailOpened } from '@cc/protocol/client'

/** A row of the inbox's Waiting (design §8): a mail that waits on the person's reply, or a session; derived, never stored (docs/state-management.md §3) */
export type WaitingRow = { kind: 'session'; item: InboxItem } | { kind: 'mail'; mail: MailItem }

/** What names a row for the cursor, which follows the row, not its place */
export const rowKeyOf = (row: WaitingRow): string => (row.kind === 'session' ? row.item.id : `mail:${row.mail.id}`)

export type InboxCursor = { key: string | null; row: number }

export const CURSOR_START: InboxCursor = { key: null, row: 0 }

/**
 * Where the cursor is after the rows changed (`keys`: `rowKeyOf`); the same object when nothing moved. It
 * follows its row; when that row leaves (Done, answered) it takes the row now at that place, or the last, and a row that comes back does
 * not pull it back. Nothing named takes the top row; a closed list resets it.
 */
export function settleCursor(keys: readonly string[], at: InboxCursor, open: boolean): InboxCursor {
  const first = keys[0]
  if (!open || first === undefined) return at.key === null && at.row === 0 ? at : CURSOR_START
  const found = at.key === null ? -1 : keys.indexOf(at.key)
  const row = found >= 0 ? found : Math.min(at.row, keys.length - 1)
  const key = keys[row] ?? first
  return key === at.key && row === at.row ? at : { key, row }
}

/** Whether a row is in the Inbox's first group, what waits on the person's answer (`waitsOnAnswer`): every mail listed waits on their reply */
export const answersRow = (row: WaitingRow): boolean => row.kind === 'mail' || waitsOnAnswer(row.item)

const rowAt = (row: WaitingRow): number => (row.kind === 'mail' ? row.mail.createdAt : waitedAt(row.item))

/** The two groups (owner, 2026-12-07, FR-15), each newest first: what waits on the person's answer, then what is to check; the cursor walks them as one list */
export function arrangeInbox(items: readonly InboxItem[], mail: { waiting: readonly MailItem[] } | null): WaitingRow[] {
  const rows: WaitingRow[] = [...(mail?.waiting ?? []).map((m) => ({ kind: 'mail', mail: m }) as const), ...items.map((item) => ({ kind: 'session', item }) as const)]
  const newest = (a: WaitingRow, b: WaitingRow) => rowAt(b) - rowAt(a)
  return [...rows.filter(answersRow).sort(newest), ...rows.filter((r) => !answersRow(r)).sort(newest)]
}

/** The Inbox's pane for a mail (B17): the session it is between the person and, whose header it shows (null: none), a reply box (to them, not from Centralu), and Done while it waits */
export function mailPane(m: Pick<MailItem, 'sender' | 'to' | 'needsReply'>): { sessionId: string | null; reply: boolean; waits: boolean } {
  const toPerson = m.to.kind === 'person'
  return { sessionId: (toPerson ? m.sender : m.to).sessionId, reply: toPerson && m.sender.kind !== 'centralu', waits: toPerson && m.needsReply }
}

/** What a mail's pane shows: the mail opened, and the mails around it in order, itself among them */
export type PaneShows = { kind: 'session'; id: string } | { kind: 'mail'; mail: MailItem; thread: readonly MailItem[] }

/**
 * A row of All mail (#2817): one reply chain, as its latest mail loaded, how many mails it holds, unread while any loaded one is, and the mail
 * of it that waits on the person, if any, whose word the row's state says (owner, 2026-12-12)
 */
export type ChainRow = { latest: MailItem; size: number; unread: boolean; waits: MailItem | null }

/**
 * All mail's rows (#2817): the feed, newest first, one row per reply chain, ordered by each chain's latest mail. The mail waiting on the person
 * comes from `waiting`, which the host sends whole, so a chain whose waiting mail is on a page not loaded yet still says so; unread is the
 * loaded pages'
 */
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

/** A proposal (#703) and an app's arrival (#1141) are rows with no session to show */
export const hasSession = (it: InboxItem): boolean => !it.proposal && !it.arrival

/** A mail opened from its row that has since left the list (answered, set aside): wide, the pane goes back to the cursor (B17) */
export const openedLeft = (openedId: string | undefined, fromList: string | null, rows: readonly WaitingRow[]): boolean =>
  openedId !== undefined && openedId === fromList && !rows.some((r) => r.kind === 'mail' && r.mail.id === openedId)

/** The pane's one rule (B17): the mail opened; wide, the cursor's row; narrow, the session covering the list */
export function paneShows(opened: MailOpened | null, wide: boolean, row: WaitingRow | undefined, cover: string | null): PaneShows | null {
  // The whole chain (#2817); an older host's answer has none, and the pane shows the mail and its replies as before
  if (opened) return { kind: 'mail', mail: opened.mail, thread: opened.chain.length > 0 ? opened.chain : [opened.mail, ...opened.replies] }
  if (!wide) return cover === null ? null : { kind: 'session', id: cover }
  if (row?.kind === 'mail') return { kind: 'mail', mail: row.mail, thread: [row.mail] }
  return row && hasSession(row.item) ? { kind: 'session', id: row.item.id } : null
}

/** The mail the number keys pick on (#2229): the one the pane shows while it waits, as only choices on screen are picked */
export function keyMailOf(shown: PaneShows | null): MailItem | null {
  return shown?.kind === 'mail' && shown.mail.needsReply ? shown.mail : null
}
