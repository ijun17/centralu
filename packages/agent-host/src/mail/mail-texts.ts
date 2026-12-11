import type { MailRow } from '../dev-services/store/mailbox.js'
import type { ReaderMail, MailView, Refusal } from './port.js'

/** Why a session that owed replies stopped answering them (W19) */
export type StopReason =
  | { why: 'person' }
  | { why: 'error'; error: string }
  | { why: 'limit' }
  | { why: 'archived' }
  | { why: 'deleted' }
  /** A session stopped it: `by` its address; `you` when the sender told is that session (provisional, owner question Q3) */
  | { why: 'stoppedBy'; by: string; you?: boolean }

/** What Centralu says to an agent about mail, in the MCP module's words (docs/agent-host/tool-profiles.md "Mail"); the mailbox gives the facts */
export type MailTexts = {
  /** W16: the recipient of `mail` marked it handled without replying; `by` is the session's label and id, or null for the person */
  handledWithoutReply(mail: MailRow, by: { name: string; id: string } | null): string
  /** W7 to W11: mail given to its reader in one input, one mail whole or a list of several */
  delivered(items: readonly ReaderMail[], view: MailView): string
  /** W17: the reader rested without answering these; `toPerson`: its open asks to the person, which it may close (docs/plans/mail-kinds.md §1.5) */
  reminder(items: readonly ReaderMail[], view: MailView, toPerson: readonly MailRow[]): string
  /** W18: `by` did not answer `mail` after two reminders, so Centralu marked it handled */
  unansweredAfterReminders(mail: MailRow, by: { name: string; id: string }): string
  /** W19: `by` stopped without answering `mail`, so Centralu marked it handled */
  stoppedWithout(mail: MailRow, by: { name: string; id: string }, reason: StopReason): string
  /** `by`, the sender of `mail`, was archived without a handoff, so its mail was withdrawn (design §12) */
  senderArchived(mail: MailRow, by: { name: string; id: string }): string
  /** Tasks this sender gave a linked machine's sessions that never arrived there (docs/plans/linked-mail.md §10), each by id and recipient's name */
  notArrived(tasks: readonly { id: string; name: string }[]): string
  unknownMessage(id: string): string
  /** A refusal of the person's reply or Done, as their window shows it: the tool's own sentence for it (owner 12-05: one sentence for both) */
  refused(r: Refusal, view: MailView): string
}
