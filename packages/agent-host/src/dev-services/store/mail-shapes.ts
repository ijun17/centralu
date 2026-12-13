import type { MailChoices } from '@cc/protocol'
import type { MailFacts, ReleaseWhy } from './mail-facts.js'
import { DAY_MS } from '../../kernel/time-constants.js'

export const MAIL_KINDS = ['message', 'notice'] as const
export type MailKind = (typeof MAIL_KINDS)[number]
export const SETTLED = ['answered', 'done', 'withdrawn'] as const
export type Settled = (typeof SETTLED)[number]

export type MailRow = {
  id: string
  sender: string
  senderProject: string | null
  kind: MailKind
  needsReply: boolean
  replyTo: string | null
  rootId: string
  causeId: string | null
  depth: number
  urgent: boolean
  body: string
  facts: MailFacts
  choices: MailChoices | null
  subject: string | null
  dedupeKey: string | null
  origin: string | null
  legacyThread: string | null
  createdAt: number
}

export type RecipientRow = {
  messageId: string
  recipient: string
  recipientProject: string | null
  via: string | null
  dueAt: number
  attemptAt: number | null
  deliveredAt: number | null
  readAt: number | null
  held: string | null
  attempts: number
  lastError: string | null
  givenAgainAt: number | null
  turnSeq: number | null
  settled: Settled | null
  settledAt: number | null
  answerId: string | null
  reminded: number
  remindedAt: number | null
  releasedAt: number | null
  releasedWhy: ReleaseWhy | null
  toldAt: number | null
}

export type NewMail = Omit<MailRow, 'rootId'> & { rootId?: string }
export type NewRecipient = Pick<RecipientRow, 'recipient' | 'dueAt'> &
  Partial<Pick<RecipientRow, 'recipientProject' | 'via' | 'deliveredAt' | 'readAt' | 'held'>>
export type HandOverScope = 'all' | { senders: readonly string[] }

export type StoredMail = MailRow & { duplicate: boolean }
export type PendingRow = { row: RecipientRow; message: MailRow }
export type RowKey = { messageId: string; recipient: string }

export class MailConflict extends Error {
  constructor(
    readonly what: 'id' | 'recipient' | 'cycle',
    readonly value: string,
  ) {
    super(what === 'id' ? `The message id ${value} is taken` : what === 'recipient' ? `The recipient ${value} is listed twice` : `The message ${value} would answer itself through its chain`)
    this.name = 'MailConflict'
  }
}

export class MailTargetMissing extends Error {
  constructor(readonly replyTo: string) {
    super(`The message ${replyTo} is not stored`)
    this.name = 'MailTargetMissing'
  }
}

export type MailboxSweepLimits = {
  waitingMs: number
  settledMs: number
  readNoticeMs: number
  batch: number
}

export const MAILBOX_RETENTION: MailboxSweepLimits = { waitingMs: 180 * DAY_MS, settledMs: 30 * DAY_MS, readNoticeMs: 14 * DAY_MS, batch: 500 }
