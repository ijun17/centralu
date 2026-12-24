import type { MailItem, MailOpened } from '@cc/protocol/client'
import type { Draft } from './conversation.js'

export type MailPeek = { state: 'reading' } | { state: 'read'; mail: MailItem } | { state: 'gone' } | { state: 'failed'; reason: string }

export type MailSlice = {
  mail: { waiting: MailItem[]; feed: MailItem[]; older: boolean } | null
  mailOpen: MailOpened | null
  replyDrafts: Record<string, Draft>
  setReplyDraft: (mailId: string, draft: Draft) => void
  replyingTo: Record<string, MailItem>
  replyTo: (sessionId: string, mail: MailItem) => void
  endReply: (sessionId: string) => void
  loadMail: () => Promise<void>
  loadOlderMail: () => Promise<void>
  openMail: (mail: MailItem) => Promise<void>
  closeMail: () => void
  mailPeeks: Record<string, MailPeek>
  peekMail: (ids: readonly string[], failedToo?: boolean) => Promise<void>
  peekFailedMail: () => void
  answerMail: (id: string, text: string, choice?: number) => Promise<boolean>
  doneMail: (id: string) => Promise<boolean>
}
