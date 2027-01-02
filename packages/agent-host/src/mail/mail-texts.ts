import type { MailRow } from '../dev-services/store/mailbox.js'
import type { ReaderMail, MailView, Refusal } from './port.js'

export type StopReason =
  | { why: 'person' }
  | { why: 'error'; error: string }
  | { why: 'limit' }
  | { why: 'archived' }
  | { why: 'deleted' }
  | { why: 'stoppedBy'; by: string; you?: boolean }

export type MailTexts = {
  handledWithoutReply(mail: MailRow, by: { name: string; id: string } | null): string
  delivered(items: readonly ReaderMail[], view: MailView): string
  reminder(items: readonly ReaderMail[], view: MailView, toPerson: readonly MailRow[]): string
  unansweredAfterReminders(mail: MailRow, by: { name: string; id: string }): string
  stoppedWithout(mail: MailRow, by: { name: string; id: string }, reason: StopReason): string
  cannotStart(mail: MailRow, by: { name: string; id: string }, error: string): string
  senderArchived(mail: MailRow, by: { name: string; id: string }): string
  unknownMessage(id: string): string
  refused(r: Refusal, view: MailView): string
  scheduled(text: string): string
  scheduleFailed(f: { text: string; words: string; once: boolean; why: string }): string
  scheduleEnded(f: { text: string; words: string }, by: { name: string; id: string }): string
}
