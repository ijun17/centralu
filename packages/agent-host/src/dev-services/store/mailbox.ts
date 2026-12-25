import type Database from 'better-sqlite3'
import { MailTable } from './mail-table.js'
import { MailMessages } from './mail-messages.js'
import { MailDeliveryRows } from './mail-delivery.js'
import { MailReplies } from './mail-replies.js'
import { MailMoves } from './mail-moves.js'
import { watched } from './mail-watched.js'

export { MailFacts, type ReleaseWhy } from './mail-facts.js'
export { HIDDEN_HOLDS, ROLE_VIA, isRoleVia } from './mail-table.js'
export { MAIL_KINDS, MAILBOX_RETENTION, MailConflict, MailTargetMissing, type HandOverScope, type MailKind, type MailRow, type MailboxSweepLimits, type NewMail, type NewRecipient, type PendingRow, type RecipientRow, type RowKey, type Settled, type StoredMail } from './mail-shapes.js'
export type { MailDeliveryRows, MailMessages, MailMoves, MailReplies }

export type MailStore = {
  readonly messages: MailMessages
  readonly delivery: MailDeliveryRows
  readonly replies: MailReplies
  readonly moves: MailMoves
  transaction<T>(fn: () => T): T
  tellChanges(listener: () => void): void
  tellRemovals(listener: () => void): void
}

export function mailStoreOf(db: Database.Database): MailStore {
  const t = new MailTable(db)
  const replies = new MailReplies(t)
  let listener = () => {}
  let removed = () => {}
  const store: MailStore = {
    messages: new MailMessages(t, () => removed()),
    delivery: new MailDeliveryRows(t),
    replies,
    moves: new MailMoves(t, replies),
    transaction: (fn) => t.transaction(fn),
    tellChanges: (l) => {
      listener = l
    },
    tellRemovals: (l) => {
      removed = l
    },
  }
  return watched(store, () => listener())
}
