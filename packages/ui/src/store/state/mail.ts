import type { MailDelivered, MailItem, MailOpened } from '@cc/protocol/client'
import type { Draft } from './conversation.js'

/** A mail line folded open (#2333): the delivered mails still kept, and how many are gone */
export type DeliveredMail = { messages: MailItem[]; gone: number }

/** The person's mailbox (design §8): "Waiting on you", every mail by time, and the mail opened in the Inbox */
export type MailSlice = {
  /** `mail.inbox`, read again on `mail_changed`; `feed` holds every page read so far, and `older` says there are more */
  mail: { waiting: MailItem[]; feed: MailItem[]; older: boolean } | null
  /** The mail opened in the Inbox (`mail.read`): the pane beside the list shows it, or narrow, over the list; null when the pane follows the cursor */
  mailOpen: MailOpened | null
  /** The unsent reply per mail id, from a pane's reply box (`ComposerMode`): not the sessions' drafts, nor in the workspace snapshot */
  replyDrafts: Record<string, Draft>
  setReplyDraft: (mailId: string, draft: Draft) => void
  /** Keeps the last list on a failure; quiet for a host with no mailbox */
  loadMail: () => Promise<void>
  /** The next page of "All mail" */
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
