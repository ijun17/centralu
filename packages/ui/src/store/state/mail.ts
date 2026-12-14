import type { MailDelivered, MailItem, MailOpened } from '@cc/protocol/client'
import type { Draft } from './conversation.js'

export type DeliveredMail = { messages: MailItem[]; gone: number }

export type MailSlice = {
  mail: { waiting: MailItem[]; feed: MailItem[]; older: boolean } | null
  mailOpen: MailOpened | null
  replyDrafts: Record<string, Draft>
  setReplyDraft: (mailId: string, draft: Draft) => void
  loadMail: () => Promise<void>
  loadOlderMail: () => Promise<void>
  openMail: (mail: MailItem) => Promise<void>
  closeMail: () => void
  readDeliveredMail: (delivered: MailDelivered[]) => Promise<DeliveredMail>
  answerMail: (id: string, text: string, choice?: number) => Promise<boolean>
  doneMail: (id: string) => Promise<boolean>
}
