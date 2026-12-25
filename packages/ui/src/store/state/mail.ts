import type { MailItem, MailOpened, MailSecret } from '@cc/protocol/client'
import type { SettledHere } from '../settledHere.js'
import { EMPTY_DRAFT, type Draft } from './conversation.js'

export type SecretEntry = { name: string; value: string }
export type DraftSecret = SecretEntry & { file: string }
export type ReplyDraft = Draft & { secrets: DraftSecret[]; entry: SecretEntry | null; waited: boolean; unsent?: boolean }
export const EMPTY_REPLY: ReplyDraft = { ...EMPTY_DRAFT, secrets: [], entry: null, waited: false }

export type MailPeek = { state: 'reading' } | { state: 'read'; mail: MailItem } | { state: 'gone' } | { state: 'failed'; reason: string }

export type MailSlice = {
  mail: { waiting: MailItem[]; feed: MailItem[]; older: boolean } | null
  mailOpen: MailOpened | null
  settledHere: SettledHere | null
  replyDrafts: Record<string, ReplyDraft>
  setReplyDraft: (mailId: string, draft: ReplyDraft) => void
  replyingTo: Record<string, MailItem>
  replyTo: (sessionId: string, mail: MailItem) => void
  endReply: (sessionId: string) => void
  loadMail: (chain?: string) => Promise<void>
  loadOlderMail: () => Promise<void>
  openMail: (mail: MailItem) => Promise<void>
  closeMail: () => void
  mailPeeks: Record<string, MailPeek>
  peekMail: (ids: readonly string[], failedToo?: boolean) => Promise<void>
  peekFailedMail: () => void
  answerMail: (id: string, text: string, choice?: number) => Promise<boolean>
  saveSecrets: (sessionId: string, secrets: readonly DraftSecret[]) => Promise<MailSecret[] | null>
  doneMail: (id: string) => Promise<boolean>
}
