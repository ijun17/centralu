import type Database from 'better-sqlite3'
import { MailTable } from './mail-table.js'
import { MailMessages } from './mail-messages.js'
import { MailDelivery } from './mail-delivery.js'
import { MailReplies } from './mail-replies.js'
import { MailMoves } from './mail-moves.js'
import { MailTurns } from './mail-turns.js'

/*
 * Mail without threads (#1684, docs/plans/mailbox.md §5, §6, store step v65): messages addressed to parties, and each
 * recipient's progress with one. The store holds the queries and the shapes they hand out, one repository per
 * responsibility; the rules (who may write, what is held, what a reply settles) are the mail module's.
 */

export { MailFacts, type ReleaseWhy } from './mail-facts.js'
export {
  HIDDEN_HOLDS,
  MAIL_KINDS,
  MAILBOX_RETENTION,
  MailConflict,
  MailTargetMissing,
  ROLE_VIA,
  isRoleVia,
  type HandOverScope,
  type MailKind,
  type MailRow,
  type MailboxSweepLimits,
  type NewMail,
  type NewRecipient,
  type PendingRow,
  type RecipientRow,
  type RowKey,
  type Settled,
  type StoredMail,
} from './mail-table.js'
export type { TurnRecord } from './mail-turns.js'
export type { MailDelivery, MailMessages, MailMoves, MailReplies, MailTurns }

/** The mail tables, one repository per responsibility; `transaction` is one unit of work across them */
export type MailStore = {
  readonly messages: MailMessages
  readonly delivery: MailDelivery
  readonly replies: MailReplies
  readonly moves: MailMoves
  readonly turns: MailTurns
  transaction<T>(fn: () => T): T
}

export function mailStoreOf(db: Database.Database): MailStore {
  const t = new MailTable(db)
  const replies = new MailReplies(t)
  return {
    messages: new MailMessages(t),
    delivery: new MailDelivery(t),
    replies,
    moves: new MailMoves(t, replies),
    turns: new MailTurns(t),
    transaction: (fn) => t.transaction(fn),
  }
}
