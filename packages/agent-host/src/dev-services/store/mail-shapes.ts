import type { MailChoices } from '@cc/protocol'
import type { MailFacts, ReleaseWhy } from './mail-facts.js'
import { DAY_MS } from '../../kernel/time-constants.js'

/*
 * The mail tables' shapes as the store hands them out, the conflicts it refuses a write with, and how long it keeps mail
 * (docs/stored-shapes.md, docs/plans/mailbox.md §6)
 */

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
  /** A session's question to the person: the answers it offers to pick from (#1630), the sender's words, so not in `facts`. Null on any other message */
  choices: MailChoices | null
  /** The subject a `send` gave the chain it starts (#2229): the sender's words, so not in `facts`. Null on any other message */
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
  /** When a turn that took this task in while it ran ended and it was given again at rest (`undeliver` with `again`, #2369); null once it no longer waits for that delivery: delivered, dismissed, released or moved */
  givenAgainAt: number | null
  turnSeq: number | null
  settled: Settled | null
  settledAt: number | null
  answerId: string | null
  reminded: number
  remindedAt: number | null
  releasedAt: number | null
  releasedWhy: ReleaseWhy | null
  /**
   * When the sender was told what became of this row: that mail an earlier build held for its link never went (`markLinkHeldTold`), or that its
   * reader stopped and still owes the reply (`markStopTold`). One row never needs both: a link hold is on the sender's copy of mail to another
   * computer, whose reader's stops that computer tells; a stop is told for a reader here
   */
  toldAt: number | null
}

/** `rootId` only for mail from another machine, whose host computed it (§14) */
export type NewMail = Omit<MailRow, 'rootId'> & { rootId?: string }
export type NewRecipient = Pick<RecipientRow, 'recipient' | 'dueAt'> &
  Partial<Pick<RecipientRow, 'recipientProject' | 'via' | 'deliveredAt' | 'readAt' | 'held'>>
/**
 * Which of the original's rows a handoff moves: all, or those of mail from these senders (the children that move, §7.7) and Centralu's mail about
 * them: a finished child's report is sent as Centralu, with the child in its `about`, so it goes with the child it reports
 */
export type HandOverScope = 'all' | { senders: readonly string[] }

/** The stored message, and whether it was there already under the sender's `dedupeKey` */
export type StoredMail = MailRow & { duplicate: boolean }
/** A row and its message: what a delivery re-reads at drain time (§8.2) */
export type PendingRow = { row: RecipientRow; message: MailRow }
/** One row by its key */
export type RowKey = { messageId: string; recipient: string }

/**
 * A message that cannot be stored as given: its id is taken (`id`), it lists a recipient twice (`recipient`), or it
 * answers a message that answers it, which would make a chain with no root (`cycle`)
 */
export class MailConflict extends Error {
  constructor(
    readonly what: 'id' | 'recipient' | 'cycle',
    readonly value: string,
  ) {
    super(what === 'id' ? `The message id ${value} is taken` : what === 'recipient' ? `The recipient ${value} is listed twice` : `The message ${value} would answer itself through its chain`)
    this.name = 'MailConflict'
  }
}

/** The reply target is not stored and no root was given: a reply's root cannot be computed (S9 `unknown_message`) */
export class MailTargetMissing extends Error {
  constructor(readonly replyTo: string) {
    super(`The message ${replyTo} is not stored`)
    this.name = 'MailTargetMissing'
  }
}

export type MailboxSweepLimits = {
  /** A message something still waits on (§6.4) is kept at most this long */
  waitingMs: number
  /** Any other message goes this long after it was sent */
  settledMs: number
  /** A notice read by every recipient goes this long after it was sent */
  readNoticeMs: number
  /** Messages per delete, so a sweep never holds the store for long */
  batch: number
}

export const MAILBOX_RETENTION: MailboxSweepLimits = { waitingMs: 180 * DAY_MS, settledMs: 30 * DAY_MS, readNoticeMs: 14 * DAY_MS, batch: 500 }
