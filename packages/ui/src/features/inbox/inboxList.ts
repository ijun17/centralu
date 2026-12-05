import type { InboxItem } from '@cc/core'
import type { MailItem } from '@cc/protocol/client'

/** A row of the inbox's Waiting (design §8): a mail that waits on the person's reply, or a session; derived, never stored (docs/state-management.md §3) */
export type WaitingRow = { kind: 'session'; item: InboxItem } | { kind: 'mail'; mail: MailItem }

/** What names a row for the cursor, which follows the row, not its place */
export const rowKeyOf = (row: WaitingRow): string => (row.kind === 'session' ? row.item.id : `mail:${row.mail.id}`)

export type InboxCursor = { key: string | null; row: number }

export const CURSOR_START: InboxCursor = { key: null, row: 0 }

/**
 * Where the cursor is after the rows changed (`keys`: Waiting's `rowKeyOf`, Tasks' `taskKey`); the same object when nothing moved. It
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
