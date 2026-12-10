import type Database from 'better-sqlite3'
import { MailTable } from './mail-table.js'
import { MailMessages } from './mail-messages.js'
import { MailDeliveryRows } from './mail-delivery.js'
import { MailReplies } from './mail-replies.js'
import { MailMoves } from './mail-moves.js'
import { watched } from './mail-watched.js'

/*
 * Mail without threads (#1684, docs/plans/mailbox.md §5, §6, store step v65): messages addressed to parties, and each
 * recipient's progress with one. The store holds the queries and the shapes they hand out, one repository per
 * responsibility; the rules (who may write, what is held, what a reply settles) are the mail module's.
 */

export { MailFacts, type ReleaseWhy } from './mail-facts.js'
export { HIDDEN_HOLDS, ROLE_VIA, isRoleVia } from './mail-table.js'
export { MAIL_KINDS, MAILBOX_RETENTION, MailConflict, MailTargetMissing, type HandOverScope, type MailKind, type MailRow, type MailboxSweepLimits, type NewMail, type NewRecipient, type PendingRow, type RecipientRow, type RowKey, type Settled, type StoredMail } from './mail-shapes.js'
export type { MailDeliveryRows, MailMessages, MailMoves, MailReplies }

/** The mail tables, one repository per responsibility; `transaction` is one unit of work across them */
export type MailStore = {
  readonly messages: MailMessages
  readonly delivery: MailDeliveryRows
  readonly replies: MailReplies
  readonly moves: MailMoves
  transaction<T>(fn: () => T): T
  /** Who is told after each change of a row that crosses a link (the host's mail, `hostMail`): one, until another takes its place */
  tellChanges(listener: () => void): void
}

/** The mail tables, watched as they are made (`watched`): no writer, the store's own included, reaches a repository that tells no one */
export function mailStoreOf(db: Database.Database): MailStore {
  const t = new MailTable(db)
  const replies = new MailReplies(t)
  let listener = () => {}
  const store: MailStore = {
    messages: new MailMessages(t),
    delivery: new MailDeliveryRows(t),
    replies,
    moves: new MailMoves(t, replies),
    transaction: (fn) => t.transaction(fn),
    tellChanges: (l) => {
      listener = l
    },
  }
  return watched(store, () => listener())
}
