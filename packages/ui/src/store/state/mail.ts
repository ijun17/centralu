import type { MailDelivered, MailItem, MailOpened, MailTaskRow, UnreachedMachine } from '@cc/protocol/client'

/** A mail line folded open (#2333): the delivered mails still kept, and how many are gone */
export type DeliveredMail = { messages: MailItem[]; gone: number }

/** The person's mailbox (design §8): "Waiting on you", every mail by time, and the mail open in the Inbox */
export type MailSlice = {
  /** `mail.inbox`, read again on `mail_changed`; `feed` holds every page read so far, and `older` says there are more */
  mail: { waiting: MailItem[]; feed: MailItem[]; older: boolean } | null
  /**
   * `mail.tasks` for the Inbox's Tasks (#1577), read on opening and on `mail_changed` while open. Null until answered
   * and again after a reconnect. A hub lists linked machines' work too; `unreached` names those missing (#2268).
   */
  mailTasks: { tasks: MailTaskRow[]; capped: number | null; unreached: UnreachedMachine[] } | null
  /** Keeps the last list on a failure */
  loadTasks: () => Promise<void>
  /** The mail open in the Inbox (`mail.read`); null when the list shows */
  mailOpen: MailOpened | null
  /** Keeps the last list on a failure; quiet for a host with no mailbox */
  loadMail: () => Promise<void>
  /** The next page of "Everything" */
  loadOlderMail: () => Promise<void>
  /** Reading it marks it read for the person */
  openMail: (id: string) => Promise<void>
  closeMail: () => void
  /**
   * A conversation's mail line (#2333): its mails read, which marks nothing read for the person (they were the session's). A mail no
   * longer kept counts as gone; a read the link lost throws.
   */
  readDeliveredMail: (delivered: MailDelivered[]) => Promise<DeliveredMail>
  /** The person's reply to mail `id`, in words or by a choice's number; false, with the host's words toasted, when refused */
  answerMail: (id: string, text: string, choice?: number) => Promise<boolean>
  /** Done on mail `id`: its needs-reply mark down without a reply; false, with the host's words toasted, when refused */
  doneMail: (id: string) => Promise<boolean>
}
