import type { InboxItem } from '@cc/core'
import type { MailItem } from '@cc/protocol/client'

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

/** The mail cards, newest first (#2229), then the sessions in their order */
export function arrangeInbox(items: readonly InboxItem[], mail: { waiting: readonly MailItem[] } | null): WaitingRow[] {
  return [...(mail?.waiting ?? []).map((m) => ({ kind: 'mail', mail: m }) as const), ...items.map((item) => ({ kind: 'session', item }) as const)]
}

/** The Inbox's pane for a mail (B17): the session it is between the person and (null: alone), a reply box (to them, not from Centralu), and the mail at its foot while it waits */
export function mailPane(m: Pick<MailItem, 'sender' | 'to' | 'needsReply'>): { sessionId: string | null; reply: boolean; waits: boolean } {
  const toPerson = m.to.kind === 'person'
  return { sessionId: (toPerson ? m.sender : m.to).sessionId, reply: toPerson && m.sender.kind !== 'centralu', waits: toPerson && m.needsReply }
}

export type PaneShows = { kind: 'session'; id: string } | { kind: 'mail'; mail: MailItem; replies: readonly MailItem[] }

/** A proposal (#703) and an app's arrival (#1141) are rows with no session to show */
export const hasSession = (it: InboxItem): boolean => !it.proposal && !it.arrival

/** A mail opened from its row that has since left the list (answered, set aside): wide, the pane goes back to the cursor (B17) */
export const openedLeft = (openedId: string | undefined, fromList: string | null, rows: readonly WaitingRow[]): boolean =>
  openedId !== undefined && openedId === fromList && !rows.some((r) => r.kind === 'mail' && r.mail.id === openedId)

/** The pane's one rule (B17): the mail opened; wide, the cursor's row; narrow, the session covering the list */
export function paneShows(opened: { mail: MailItem; replies: readonly MailItem[] } | null, wide: boolean, row: WaitingRow | undefined, cover: string | null): PaneShows | null {
  if (opened) return { kind: 'mail', mail: opened.mail, replies: opened.replies }
  if (!wide) return cover === null ? null : { kind: 'session', id: cover }
  if (row?.kind === 'mail') return { kind: 'mail', mail: row.mail, replies: [] }
  return row && hasSession(row.item) ? { kind: 'session', id: row.item.id } : null
}

/** The mail the number keys pick on (#2229): the one the pane shows while it waits, as only choices on screen are picked */
export function keyMailOf(shown: PaneShows | null): MailItem | null {
  return shown?.kind === 'mail' && shown.mail.needsReply ? shown.mail : null
}
