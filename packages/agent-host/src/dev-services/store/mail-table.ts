import type Database from 'better-sqlite3'
import { z } from 'zod'
import { MailChoices } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'
import { MailFacts, RELEASE_WHY, type ReleaseWhy } from './mail-facts.js'
import { DAY_MS } from '../../kernel/time-constants.js'

/*
 * The mail tables' shapes, the SQL every repository of them shares, and the reads under them (mailbox.ts). A word this
 * build does not know reads as a default (docs/stored-shapes.md): a kind as `notice`, a `settled` word as `done`, a release
 * reason as null; an earlier build's words are rewritten on open (`old-mail-words.ts`), and `facts` read key by key (`factsFrom`).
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

export type MailSql = {
  id: string
  sender: string
  sender_project: string | null
  kind: string
  needs_reply: number
  reply_to: string | null
  root_id: string
  cause_id: string | null
  depth: number
  urgent: number
  body: string
  facts: string
  choices: string | null
  subject: string | null
  dedupe_key: string | null
  origin: string | null
  legacy_thread: string | null
  created_at: number
}

export type RecipientSql = {
  message_id: string
  recipient: string
  recipient_project: string | null
  via: string | null
  due_at: number
  attempt_at: number | null
  delivered_at: number | null
  read_at: number | null
  held: string | null
  attempts: number
  last_error: string | null
  given_again_at: number | null
  turn_seq: number | null
  settled: string | null
  settled_at: number | null
  answer_id: string | null
  reminded: number
  reminded_at: number | null
  released_at: number | null
  released_why: string | null
  told_at: number | null
}

/** A `LIKE … ESCAPE '\'` pattern for what starts with `prefix` */
export const likePrefix = (prefix: string) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** A row watched for an answer: of a needsReply message (§4). `m` is the message, `r` the row */
export const WATCHED = `m.needs_reply = 1`
/**
 * A row that may be delivered: not read, not held (or let go by the person), and not released. A withdrawn
 * or handled mail is still delivered: either takes only its needs-reply mark down (design §5.4). An error or a usage limit releases what it settled before it was delivered (`OwedReplies.stopped`); a stop by the person or a
 * session holds its waiting mail outside this query (`ReceiverState.stoppedAt`, owner 12-06)
 */
export const WAITING = `r.read_at IS NULL AND (r.held IS NULL OR r.held = 'released') AND r.released_at IS NULL`
/** Held for a reason the person acts on */
export const HELD = `r.held IS NOT NULL AND r.held NOT IN ('released', 'dismissed')`
/** A row the unanswered reminder watches (`awaitingAnswer`, docs/plans/mailbox.md §10.2) */
export const AWAITING = `m.kind = 'message' AND m.needs_reply = 1 AND r.delivered_at IS NOT NULL AND r.settled IS NULL AND r.released_at IS NULL
  AND r.answer_id IS NULL AND (r.held IS NULL OR r.held = 'released')`
/** Message `n` is Centralu's unanswered reminder (`MessageService.remind`) */
export const isReminder = (n: string) => `(${n}.sender = 'centralu' AND ${n}.kind = 'notice' AND json_valid(${n}.facts) AND json_type(${n}.facts, '$.reminder') IS NOT NULL)`
/**
 * The `via` of a recipient row sent to the Assistant's role rather than to one session (§7.7). Every build the store's
 * floor admits writes it, and store step 79 rewrote the rows an older build wrote `'orchestrator'` (#2532)
 */
export const ROLE_VIA = 'assistant'
/** Whether a row's `via` is the Assistant's role */
export const isRoleVia = (via: unknown): boolean => via === ROLE_VIA

/** Holds about one recipient's delivery: let go when a row moves to another recipient, for delivery to judge again */
export const RECIPIENT_HOLD_WORDS = ['uncertain', 'failed', 'loop', 'policy'] as const
/** `RECIPIENT_HOLD_WORDS` as an SQL list, for `held IN ...` */
export const RECIPIENT_HOLDS = `(${RECIPIENT_HOLD_WORDS.map((w) => `'${w}'`).join(', ')})`

/**
 * The hold an earlier build put on a sender's copy of mail across while its link was down. Nothing holds mail for its link now (a send then is
 * refused): rows it held never go, their senders are told so once (`linkHeldUntold`), and they are left out of the person's held mail and of a
 * hub's offer until the contract step deletes them (#2633)
 */
export const LINK_HOLD = 'link' as const

/** The `SET` term every writer of `settled` carries: a row settled (`after`, the value it ends with) is held for its link no more, as it never goes */
export const linkHoldEnds = (after: string): string => `held = CASE WHEN held = '${LINK_HOLD}' AND ${after} IS NOT NULL THEN NULL ELSE held END`

/** Holds that keep a message from its recipient altogether: it was not told of it, so it reads as a phantom (§5.5) */
export const HIDDEN_HOLDS = ['policy', 'loop'] as const
export const HIDDEN_SQL = HIDDEN_HOLDS.map((w) => `'${w}'`).join(', ')

/** The ids as one JSON parameter, read with `json_each` */
export const idList = (ids: readonly string[]): string => JSON.stringify(ids)

export class MailTable {
  /** Whether a `facts` that did not read was logged: once per store, so a run of bad rows does not flood the log */
  private factsWarned = false

  constructor(readonly db: Database.Database) {}

  /** One unit of work. `immediate`, so a read then write cannot interleave with another writer */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  /** The message `id`, or undefined */
  message(id: string): MailRow | undefined {
    const row = this.db.prepare<[string], MailSql>(`SELECT * FROM mail WHERE id = ?`).get(id)
    return row && this.toMail(row)
  }

  toMail(r: MailSql): MailRow {
    return {
      id: r.id,
      sender: r.sender,
      senderProject: r.sender_project,
      kind: MAIL_KINDS.find((k) => k === r.kind) ?? 'notice',
      needsReply: r.needs_reply === 1,
      replyTo: r.reply_to,
      rootId: r.root_id,
      causeId: r.cause_id,
      depth: r.depth,
      urgent: r.urgent === 1,
      body: r.body,
      facts: this.readFacts(r.id, r.facts),
      choices: choicesFrom(r.choices),
      subject: r.subject,
      dedupeKey: r.dedupe_key,
      origin: r.origin,
      legacyThread: r.legacy_thread,
      createdAt: r.created_at,
    }
  }

  /** `facts` as stored, read by `factsFrom`; what does not read is said once per store, naming the message */
  private readFacts(id: string, raw: string): MailFacts {
    const value = parseJson(raw)
    const facts = factsFrom(value)
    if (!this.factsWarned && (!isObj(value) || Object.keys(facts).length < Object.keys(value).length)) {
      this.factsWarned = true
      console.warn(`[mail] the facts of message ${id} do not read whole; what does not read is left out: ${raw.slice(0, 120)}`)
    }
    return facts
  }

  /** Rows with `where` over `r` (the row) and `m` (its message), `args` filling its `?` or `@names` */
  rows(where: string, ...args: unknown[]): RecipientRow[] {
    return this.db
      .prepare<unknown[], RecipientSql>(`SELECT r.* FROM mail_recipients r JOIN mail m ON m.id = r.message_id WHERE ${where}`)
      .all(...args)
      .map(toRecipient)
  }

  messages(where: string, ...args: unknown[]): MailRow[] {
    return this.db
      .prepare<unknown[], MailSql>(`SELECT m.* FROM mail m WHERE ${where}`)
      .all(...args)
      .map((r) => this.toMail(r))
  }

  /** Each row with its message; a row whose message is gone is left out */
  withMessages(rows: readonly RecipientRow[]): PendingRow[] {
    return rows.flatMap((row) => {
      const message = this.message(row.messageId)
      return message ? [{ row, message }] : []
    })
  }

  /** Newest first, before the message `before` when given (by time, then id); none when `before` is not stored */
  page(where: string, key: string, opts: { before?: string; limit: number }): MailRow[] {
    const anchor = opts.before === undefined ? undefined : this.message(opts.before)
    if (opts.before !== undefined && !anchor) return []
    return this.messages(
      `${where} AND (@at IS NULL OR m.created_at < @at OR (m.created_at = @at AND m.id < @id)) ORDER BY m.created_at DESC, m.id DESC LIMIT @limit`,
      { key, at: anchor?.createdAt ?? null, id: anchor?.id ?? '', limit: opts.limit },
    )
  }

  /**
   * `UPDATE mail_recipients SET <set> WHERE recipient = ? [AND <also>] AND message_id IN <ids>`, the ids passed as one JSON parameter read with
   * `json_each`; `setArgs` fill the `?` of `set`. Returns the rows changed
   */
  update(set: string, setArgs: readonly (string | number | null)[], recipient: string, ids: readonly string[], also?: string): number {
    return this.db
      .prepare(`UPDATE mail_recipients SET ${set} WHERE recipient = ?${also ? ` AND ${also}` : ''} AND message_id IN (SELECT value FROM json_each(?))`)
      .run(...setArgs, recipient, JSON.stringify(ids)).changes
  }

  /** Deletes those of `ids` no row names any more */
  dropOrphans(ids: readonly string[], opts: { keepPerson?: boolean } = {}): void {
    this.db
      .prepare(
        `DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = mail.id)
           AND (? = 0 OR sender <> 'person')`,
      )
      .run(idList(ids), opts.keepPerson ? 1 : 0)
  }
}

export function toRecipient(r: RecipientSql): RecipientRow {
  return {
    messageId: r.message_id,
    recipient: r.recipient,
    recipientProject: r.recipient_project,
    via: r.via,
    dueAt: r.due_at,
    attemptAt: r.attempt_at,
    deliveredAt: r.delivered_at,
    readAt: r.read_at,
    held: r.held,
    attempts: r.attempts,
    lastError: r.last_error,
    givenAgainAt: r.given_again_at,
    turnSeq: r.turn_seq,
    settled: r.settled === null ? null : (SETTLED.find((s) => s === r.settled) ?? 'done'),
    settledAt: r.settled_at,
    answerId: r.answer_id,
    reminded: r.reminded,
    remindedAt: r.reminded_at,
    releasedAt: r.released_at,
    releasedWhy: RELEASE_WHY.find((w) => w === r.released_why) ?? null,
    toldAt: r.told_at,
  }
}

/**
 * Facts as stored, read key by key (docs/stored-shapes.md rule 3): a value that is not a JSON object reads as `{}`, and a
 * known key whose value is not the shape §5.4 gives is left out, alone; a key a newer build added is kept. A v61
 * `waitingOn` (the thread ids still going, §6.3) reads as their count
 */
function factsFrom(raw: unknown): MailFacts {
  if (!isObj(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    const v = key === 'waitingOn' && Array.isArray(value) ? value.length : value
    const shape = (MailFacts.shape as Record<string, z.ZodType | undefined>)[key]
    if (!shape || shape.safeParse(v).success) out[key] = v
  }
  return MailFacts.parse(out)
}

/** A question's choices as stored (`mail.choices`, #1630): a JSON array of 2 to 6 strings; null, or anything that does not read as that, is none (stored-shapes.md rule 3) */
function choicesFrom(raw: string | null): MailChoices | null {
  if (raw === null) return null
  const parsed = MailChoices.safeParse(parseJson(raw))
  return parsed.success ? parsed.data : null
}
