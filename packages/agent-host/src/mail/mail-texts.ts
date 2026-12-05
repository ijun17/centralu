import type { MailRow } from '../dev-services/store/mailbox.js'
import type { AcrossFact } from './across-fact.js'
import type { MailItem, MailView } from './port.js'

/** Why a session that owed replies stopped answering them (W19) */
export type StopReason =
  | { why: 'person' }
  | { why: 'error'; error: string }
  | { why: 'limit' }
  | { why: 'archived' }
  | { why: 'deleted' }
  /** A session stopped it: `by` its address; `you` when the sender told is that session (provisional, owner question Q3) */
  | { why: 'stoppedBy'; by: string; you?: boolean }

/** How the person closes a chain: Mark done is `finished`, Drop is `dropped` */
export type CloseOutcome = 'finished' | 'failed' | 'stopped' | 'dropped'

/** What Centralu says to an agent about mail, in the MCP module's words (docs/agent-host/tool-profiles.md "Mail"); the mailbox gives the facts */
export type MailTexts = {
  /** What a session whose work the person closed is told: what the person did, and the ids of what it asked that were withdrawn */
  chainClosed(root: string, outcome: CloseOutcome, ids: readonly string[]): string
  /** W16: the recipient of `mail` marked it handled without replying; `by` is the session's label and id, or null for the person */
  handledWithoutReply(mail: MailRow, by: { name: string; id: string } | null): string
  /** W7 to W11: mail given to its reader in one input, one mail whole or a list of several */
  delivered(items: readonly MailItem[], view: MailView): string
  /** W17: the reader rested without replying to these */
  reminder(items: readonly MailItem[], view: MailView): string
  /** W18: `by` did not answer `mail` after two reminders, so Centralu marked it handled */
  unansweredAfterReminders(mail: MailRow, by: { name: string; id: string }): string
  /** W19: `by` stopped without answering `mail`, so Centralu marked it handled */
  stoppedWithout(mail: MailRow, by: { name: string; id: string }, reason: StopReason): string
  /** `by`, the sender of `mail`, was archived without a handoff, so its mail was withdrawn (design §12) */
  senderArchived(mail: MailRow, by: { name: string; id: string }): string
  /** Tasks this sender gave a linked machine's sessions that never arrived there (docs/plans/linked-mail.md §10), each by id and recipient's name */
  notArrived(tasks: readonly { id: string; name: string }[]): string
  /** A reply whose `id` this host does not keep, refused as `unknown_message` */
  unknownMessage(id: string): string
  /** A send to another computer that did not go, as the person's window shows it; `to`: the recipient's name */
  acrossRefused(said: AcrossFact, to?: string): string
}
