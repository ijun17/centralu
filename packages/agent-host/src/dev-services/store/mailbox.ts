import type Database from 'better-sqlite3'
import { z } from 'zod'
import { MailChoices } from '@cc/protocol'
import { isObj } from '../../json-value.js'
import { isPerson, parseAddress } from '../../mail/address.js'
import { parseJson } from './json.js'
import { MailFacts, RELEASE_WHY, type ReleaseWhy } from './mail-facts.js'
import { oneRow } from './rows.js'

/*
 * Mail without threads (#1684, docs/plans/mailbox.md §5, §6, store step v65): messages addressed to parties, and each
 * recipient's progress with one. This file holds the queries and the shapes they hand out; the rules (who may write,
 * what is held, what a reply settles) are the message service's (slice M2). Nothing outside `store/` reads these
 * tables before slice M3a.
 *
 * **A word this build does not know reads as a default** (docs/stored-shapes.md): a kind as `notice`, a `settled` word as
 * `legacy`, a release reason as null. A `facts` key that does not read is left out, and a `facts` that is not an object
 * reads as `{}` (`factsFrom`).
 */

export const MAIL_KINDS = ['message', 'task', 'report', 'notice'] as const
export type MailKind = (typeof MAIL_KINDS)[number]
const SETTLED = ['answered', 'done', 'withdrawn', 'reported', 'gone', 'legacy'] as const
export type Settled = (typeof SETTLED)[number]
export { MailFacts, type ReleaseWhy }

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
  /** The subject a `send` gave the chain it starts (#2229), on one line and cut (`SUBJECT_CHARS`): the sender's words, so not in `facts`. Null on any other message */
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

const DAY = 24 * 60 * 60 * 1000
export const MAILBOX_RETENTION: MailboxSweepLimits = { waitingMs: 180 * DAY, settledMs: 30 * DAY, readNoticeMs: 14 * DAY, batch: 500 }

type MailSql = {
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

type RecipientSql = {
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
const likePrefix = (prefix: string) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** A row watched for an answer: of a needsReply message or a task (§4). `m` is the message, `r` the row */
const WATCHED = `(m.needs_reply = 1 OR m.kind = 'task')`
/** A row that may be delivered: not read, not held (or let go by the person), and not withdrawn or gone (§8.2 step 1) */
const WAITING = `r.read_at IS NULL AND (r.held IS NULL OR r.held = 'released') AND COALESCE(r.settled, '') NOT IN ('withdrawn', 'gone')`
/** Held for a reason the person acts on */
const HELD = `r.held IS NOT NULL AND r.held NOT IN ('released', 'dismissed')`
/** A row the unanswered reminder watches (`awaitingAnswer`, docs/plans/mailbox.md §10.2) */
const AWAITING = `m.kind = 'message' AND m.needs_reply = 1 AND r.delivered_at IS NOT NULL AND r.settled IS NULL AND r.released_at IS NULL
  AND r.answer_id IS NULL AND (r.held IS NULL OR r.held = 'released')`
/** Message `n` is Centralu's unanswered reminder (`MessageService.remind`) */
const isReminder = (n: string) => `(${n}.sender = 'centralu' AND ${n}.kind = 'notice' AND json_valid(${n}.facts) AND json_type(${n}.facts, '$.reminder') IS NOT NULL)`
/** A message that waits for a reply: a task, or a message that needs one (the Inbox's Tasks, #1577) */
const WORK = `(m.kind = 'task' OR (m.kind = 'message' AND m.needs_reply = 1))`
/**
 * The `via` of a recipient row sent to the Assistant's role rather than to one session (§7.7): `ROLE_VIA` since #2133 step 4, `'orchestrator'`
 * before. A row keeps the word it was written with and stays on this machine, and every build that can open the store (v68 on) reads both
 */
export const ROLE_VIA = 'assistant'
const ROLE_VIA_WORDS = [ROLE_VIA, 'orchestrator'] as const
/** Whether a row's `via` is the Assistant's role, under either name */
export const isRoleVia = (via: unknown): boolean => (ROLE_VIA_WORDS as readonly unknown[]).includes(via)
/** The same, as an SQL list */
const ROLE_VIAS = `(${ROLE_VIA_WORDS.map((w) => `'${w}'`).join(', ')})`

/** Holds about one recipient's delivery: let go when a row moves to another recipient, for delivery to judge again */
const RECIPIENT_HOLD_WORDS = ['uncertain', 'failed', 'loop', 'policy'] as const
/** `RECIPIENT_HOLD_WORDS` as an SQL list, for `held IN ...` */
const RECIPIENT_HOLDS = `(${RECIPIENT_HOLD_WORDS.map((w) => `'${w}'`).join(', ')})`

/** The hold of a sender's copy of mail across while its link is down (docs/plans/linked-mail.md §12): its sender acts on it, never the person */
export const LINK_HOLD = 'link' as const

/** The `SET` term every writer of `settled` carries: a row settled (`after`, the value it ends with) is held for its link no more, as it never goes */
const linkHoldEnds = (after: string): string => `held = CASE WHEN held = '${LINK_HOLD}' AND ${after} IS NOT NULL THEN NULL ELSE held END`

/** Holds that keep a message from its recipient altogether: it was not told of it, so it reads as a phantom (§5.5) */
export const HIDDEN_HOLDS = ['policy', 'loop'] as const
const HIDDEN_SQL = HIDDEN_HOLDS.map((w) => `'${w}'`).join(', ')

/**
 * A recipient row `r` of work `m` that Tasks lists as not done (one row of the list each): not settled, a question to the person an older build settled
 * `legacy` and nobody answered, or the person's task reported back in a chain not closed (their review). Not one dismissed, nor one to the person kept
 * from them, which Tasks leaves out. It mirrors `taskState` and `hiddenFromPerson` in mail/person.ts, in SQL so the cap is the store's; the test
 * "OPEN_ROW (the store) and taskState (tasks()) agree on what is not done" in mail/person.test.ts sweeps every branch of both and keeps them equal
 */
const OPEN_ROW = `(COALESCE(r.held, '') <> 'dismissed' AND NOT (r.recipient = 'person' AND COALESCE(r.held, '') IN (${HIDDEN_SQL})) AND (
  r.settled IS NULL
  OR (r.recipient = 'person' AND r.settled = 'legacy' AND r.answer_id IS NULL)
  OR (m.sender = 'person' AND m.kind = 'task' AND r.settled = 'reported'
      AND NOT EXISTS (SELECT 1 FROM mail c WHERE c.id = m.root_id AND json_valid(c.facts) AND json_extract(c.facts, '$.closed') IS NOT NULL))
))`
/** Open work, newest first, with the running total of its open rows (`upto`): the newest messages up to a total are the ones a cap on rows lists */
const OPEN_RUN = `SELECT id, SUM(n) OVER (ORDER BY created_at DESC, id DESC ROWS UNBOUNDED PRECEDING) AS upto FROM (
  SELECT m.id, m.created_at, (SELECT COUNT(*) FROM mail_recipients r WHERE r.message_id = m.id AND ${OPEN_ROW}) AS n FROM mail m WHERE ${WORK}
) WHERE n > 0`

/** The ids as one JSON parameter, read with `json_each` */
const idList = (ids: readonly string[]): string => JSON.stringify(ids)

export class MailboxRecords {
  /** Whether a `facts` that did not read was logged: once per store, so a run of bad rows does not flood the log */
  private factsWarned = false

  constructor(private readonly db: Database.Database) {}

  /** One unit of work. `immediate`, so a read then write cannot interleave with another writer */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  /** Whether `sender` has a message stored under `dedupeKey` */
  hasDedupe(sender: string, dedupeKey: string): boolean {
    return this.db.prepare(`SELECT 1 FROM mail WHERE sender = ? AND dedupe_key = ?`).get(sender, dedupeKey) !== undefined
  }

  // ── Writing ──

  /**
   * Stores a message and a row for each recipient. The root is `rootId` when given, else the reply target's stored root,
   * else the message's own id. A duplicate `(sender, dedupeKey)` returns the stored message with `duplicate: true` and
   * writes nothing. A taken id, a recipient listed twice, or a reply that its own chain answers throws `MailConflict`.
   * Returns the message as stored and read back (its `facts` as `factsFrom` reads them)
   */
  insert(mail: NewMail, recipients: readonly NewRecipient[]): StoredMail {
    return this.transaction(() => {
      if (mail.dedupeKey !== null) {
        const stored = this.db.prepare<[string, string], MailSql>(`SELECT * FROM mail WHERE sender = ? AND dedupe_key = ?`).get(mail.sender, mail.dedupeKey)
        if (stored) return { ...this.toMail(stored), duplicate: true }
      }
      if (this.db.prepare(`SELECT 1 FROM mail WHERE id = ?`).get(mail.id)) throw new MailConflict('id', mail.id)
      const twice = recipients.find((r, i) => recipients.findIndex((x) => x.recipient === r.recipient) !== i)
      if (twice) throw new MailConflict('recipient', twice.recipient)
      if (mail.replyTo !== null && this.answersItself(mail.id, mail.replyTo)) throw new MailConflict('cycle', mail.id)
      let rootId = mail.rootId ?? mail.id
      if (mail.rootId === undefined && mail.replyTo !== null) {
        const target = this.db.prepare<[string], { root_id: string }>(`SELECT root_id FROM mail WHERE id = ?`).get(mail.replyTo)
        if (!target) throw new MailTargetMissing(mail.replyTo)
        rootId = target.root_id
      }
      this.db
        .prepare(
          `INSERT INTO mail (id, sender, sender_project, kind, needs_reply, reply_to, root_id, cause_id, depth, urgent, body, facts, choices, subject, dedupe_key, origin, legacy_thread, created_at)
           VALUES (@id, @sender, @senderProject, @kind, @needsReply, @replyTo, @rootId, @causeId, @depth, @urgent, @body, @facts, @choices, @subject, @dedupeKey, @origin, @legacyThread, @createdAt)`,
        )
        .run({
          id: mail.id,
          sender: mail.sender,
          senderProject: mail.senderProject,
          kind: mail.kind,
          needsReply: mail.needsReply ? 1 : 0,
          replyTo: mail.replyTo,
          rootId,
          causeId: mail.causeId,
          depth: mail.depth,
          urgent: mail.urgent ? 1 : 0,
          body: mail.body,
          facts: JSON.stringify(mail.facts),
          choices: mail.choices ? JSON.stringify(mail.choices) : null,
          subject: mail.subject,
          dedupeKey: mail.dedupeKey,
          origin: mail.origin,
          legacyThread: mail.legacyThread,
          createdAt: mail.createdAt,
        })
      const row = this.db.prepare(
        `INSERT INTO mail_recipients (message_id, recipient, recipient_project, via, due_at, delivered_at, read_at, held)
         VALUES (@messageId, @recipient, @recipientProject, @via, @dueAt, @deliveredAt, @readAt, @held)`,
      )
      for (const r of recipients) {
        row.run({ messageId: mail.id, recipient: r.recipient, dueAt: r.dueAt, recipientProject: r.recipientProject ?? null, via: r.via ?? null, deliveredAt: r.deliveredAt ?? null, readAt: r.readAt ?? null, held: r.held ?? null })
      }
      const stored = oneRow(this.db.prepare<[string], MailSql>(`SELECT * FROM mail WHERE id = ?`).get(mail.id))
      return { ...this.toMail(stored), duplicate: false }
    })
  }

  /** A message's words and facts written again, its rows left as they are (an unread pause update, `updateInPlace`); returns it as stored now */
  rewrite(id: string, body: string, facts: MailFacts): MailRow | undefined {
    this.db.prepare(`UPDATE mail SET body = ?, facts = ? WHERE id = ?`).run(body, JSON.stringify(facts), id)
    return this.message(id)
  }

  /** A message's sender changed, its rows left as they are: a task across a link handed over on the hub, under its one id on both sides (#1948 step 6) */
  repoint(id: string, sender: string, senderProject: string | null, facts: MailFacts): void {
    this.db.prepare(`UPDATE mail SET sender = ?, sender_project = ?, facts = ? WHERE id = ?`).run(sender, senderProject, JSON.stringify(facts), id)
  }

  /**
   * Whether a new message `id` answering `replyTo` would close a loop: `replyTo` is `id` itself, or its chain reaches
   * `id` (a message from another machine stored before the one it answers, §14). Walks only when something stored
   * answers `id`; `UNION` ends the walk on a loop already stored
   */
  private answersItself(id: string, replyTo: string): boolean {
    if (replyTo === id) return true
    if (!this.db.prepare(`SELECT 1 FROM mail WHERE reply_to = ?`).get(id)) return false
    return !!this.db
      .prepare(
        `WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT m.reply_to FROM mail m JOIN up ON m.id = up.id WHERE m.reply_to IS NOT NULL)
         SELECT 1 FROM up WHERE id = ?`,
      )
      .get(replyTo, id)
  }

  // ── Reading ──

  message(id: string): MailRow | undefined {
    const row = this.db.prepare<[string], MailSql>(`SELECT * FROM mail WHERE id = ?`).get(id)
    return row && this.toMail(row)
  }

  recipients(messageId: string): RecipientRow[] {
    return this.rows(`r.message_id = ? ORDER BY r.recipient`, messageId)
  }

  recipient(messageId: string, address: string): RecipientRow | undefined {
    return this.rows(`r.message_id = ? AND r.recipient = ?`, messageId, address)[0]
  }

  /**
   * The messages `id` answers, nearest first, at most `limit`: its reply target, that one's, and so on up to the root.
   * The walk itself stops at `limit`, so a loop of replies (refused by `insert`, but a store is not trusted) still ends
   */
  chain(id: string, limit: number): MailRow[] {
    return this.db
      .prepare<{ id: string; limit: number }, MailSql>(
        `WITH RECURSIVE up(id, n) AS (
           SELECT reply_to, 1 FROM mail WHERE id = @id AND reply_to IS NOT NULL AND @limit > 0
           UNION ALL SELECT m.reply_to, up.n + 1 FROM mail m JOIN up ON m.id = up.id WHERE m.reply_to IS NOT NULL AND up.n < @limit
         )
         SELECT m.* FROM up JOIN mail m ON m.id = up.id ORDER BY up.n LIMIT @limit`,
      )
      .all({ id, limit })
      .map((r) => this.toMail(r))
  }

  /** The last `limit` messages of a root, or the last before the message `before`, oldest first; none when `before` is not stored */
  byRoot(rootId: string, opts: { before?: string; limit: number }): MailRow[] {
    return this.page(`m.root_id = @key`, rootId, opts).reverse()
  }

  /**
   * The last `limit` messages of a root in the order they were stored, each with its number in `mail_numbers` (given here to those that have none
   * yet, in the order stored): a number that is the message's own for good and never given to another, what the person's window pages by (§12)
   */
  numbered(rootId: string, limit: number): { m: MailRow; n: number }[] {
    return this.transaction(() => {
      this.db.prepare(`INSERT OR IGNORE INTO mail_numbers (message_id) SELECT id FROM mail WHERE root_id = ? ORDER BY rowid`).run(rootId)
      return this.db
        .prepare<[string, number], MailSql & { n: number }>(
          `SELECT * FROM (SELECT k.n AS n, m.* FROM mail m JOIN mail_numbers k ON k.message_id = m.id WHERE m.root_id = ? ORDER BY k.n DESC LIMIT ?) ORDER BY n`,
        )
        .all(rootId, limit)
        .map((r) => ({ m: this.toMail(r), n: r.n }))
    })
  }

  /**
   * Messages to or from `address`, newest first, `limit` of them, before the message `before` when given (none when it
   * is not stored). The two sides are a `UNION` of two index reads (`mail_sender`, `mail_recipients_by`), not a scan
   */
  feedOf(address: string, opts: { before?: string; limit: number }): MailRow[] {
    return this.page(`m.id IN (SELECT id FROM mail WHERE sender = @key UNION SELECT message_id FROM mail_recipients WHERE recipient = @key)`, address, opts)
  }

  /**
   * Centralu's reports on a task, oldest first: replying to it, or the report that covered it (one report per giver at a turn's end, #2348), which
   * its row names as its answer (`MessageService.report`)
   */
  reportsOn(taskId: string): MailRow[] {
    return this.messages(
      `m.kind = 'report' AND m.sender = 'centralu' AND (m.reply_to = @id OR m.id IN (SELECT answer_id FROM mail_recipients WHERE message_id = @id AND answer_id IS NOT NULL))
       ORDER BY m.created_at, m.id`,
      { id: taskId },
    )
  }

  /** The newest message moved from the v61 thread `threadId` (§6.3) that `recipient` was sent: what the old tool's `thread` names (§11.3) */
  newestLegacyTo(threadId: string, recipient: string): MailRow | undefined {
    return this.messages(
      `m.legacy_thread = ? AND EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.recipient = ?) ORDER BY m.created_at DESC, m.id DESC LIMIT 1`,
      threadId,
      recipient,
    )[0]
  }

  /** The chains moved from the v61 thread `threadId` (§6.3), the newest first: what an old thread's id names in the person's window */
  movedFrom(threadId: string): string[] {
    return this.db
      .prepare<[string], { root_id: string }>(`SELECT root_id FROM mail WHERE legacy_thread = ? GROUP BY root_id ORDER BY MAX(created_at) DESC`)
      .all(threadId)
      .map((r) => r.root_id)
  }

  /** Whether a message of `sender` moved from a v61 thread (§6.3) has a row for `recipient`: the old build let it write there */
  movedTo(sender: string, recipient: string): boolean {
    return this.messages(`m.sender = ? AND m.legacy_thread IS NOT NULL AND EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.recipient = ?) LIMIT 1`, sender, recipient).length > 0
  }

  /** The oldest task of `origin` to `recipient`, settled or not: the start_agent task a hub's session started a session here with names that session */
  firstTask(recipient: string, origin: string): MailRow | undefined {
    return this.messages(
      `m.id IN (SELECT message_id FROM mail_recipients WHERE recipient = ?) AND m.kind = 'task' AND m.origin = ? ORDER BY m.created_at, m.id LIMIT 1`,
      recipient,
      origin,
    )[0]
  }

  /** The newest task from `sender` whose row to `recipient` is not settled */
  newestTask(sender: string, recipient: string): MailRow | undefined {
    return this.messages(
      `m.sender = ? AND m.kind = 'task' AND EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.recipient = ? AND r.settled IS NULL)
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1`,
      sender,
      recipient,
    )[0]
  }

  /**
   * The messages that wait for a reply (tasks, and messages that need one: the Inbox's Tasks, #1577), newest first: the newest of those still open
   * whose open rows (`OPEN_ROW`, one row of the list each) come to at most `open`, and the newest `limit` of all. So open work is never pushed out by
   * what is done, and a message's rows are listed all or none. A scan of the table, which no index serves: measured at 0.17 ms on a store of 164 messages
   */
  newestWork(limit: number, open: number): MailRow[] {
    const newest = 'ORDER BY m.created_at DESC, m.id DESC'
    return this.messages(
      `${WORK} AND (
         m.id IN (SELECT id FROM (${OPEN_RUN}) WHERE upto <= ?)
         OR m.id IN (SELECT m.id FROM mail m WHERE ${WORK} ${newest} LIMIT ?)
       ) ${newest}`,
      open,
      limit,
    )
  }

  /** How many open rows `newestWork(_, open)` lists, and how many there are in all: past `listed`, the oldest are not listed (the Inbox's Tasks says so) */
  openWorkRows(open: number): { listed: number; total: number } {
    const n = this.db
      .prepare<[number], { listed: number; total: number }>(
        `SELECT COALESCE(MAX(CASE WHEN upto <= ? THEN upto END), 0) AS listed, COALESCE(MAX(upto), 0) AS total FROM (${OPEN_RUN})`,
      )
      .get(open)
    return { listed: n?.listed ?? 0, total: n?.total ?? 0 }
  }

  // ── Delivery ──

  /**
   * What `recipient` may be delivered, with its message, oldest first: rows waiting and due by `now`, not delivered yet
   * (or, with `again`, delivered and still unread: a wake that points at what has not been read)
   */
  pendingFor(recipient: string, now: number, again = false): PendingRow[] {
    return this.withMessages(
      this.rows(`r.recipient = ? AND ${WAITING} AND r.due_at <= ? AND (r.delivered_at IS NULL OR ? = 1) ORDER BY m.created_at, m.id`, recipient, now, again ? 1 : 0),
    )
  }

  /** What `recipient` may read and has not, due or not and delivered or not, with its message, oldest first: not what is held out (a phantom, §5.5), withdrawn or gone (`mail read` with no id, the Inbox; §8.4) */
  unreadFor(recipient: string): PendingRow[] {
    return this.withMessages(
      this.rows(
        `r.recipient = ? AND r.read_at IS NULL AND COALESCE(r.settled, '') NOT IN ('withdrawn', 'gone') AND COALESCE(r.held, '') NOT IN (${HIDDEN_SQL}, 'dismissed') ORDER BY m.created_at, m.id`,
        recipient,
      ),
    )
  }

  /**
   * The recipients with mail waiting to be delivered, due or not: whom the delivery sweep looks at. `nextDue` says when
   * one not due yet is
   */
  dueRecipients(): string[] {
    return this.db
      .prepare<[], { recipient: string }>(`SELECT DISTINCT r.recipient FROM mail_recipients r WHERE r.delivered_at IS NULL AND ${WAITING}`)
      .all()
      .map((r) => r.recipient)
  }

  /** When the first of `recipient`'s waiting mail not due by `after` becomes due, or null */
  nextDue(recipient: string, after: number): number | null {
    const row = this.db
      .prepare<[string, number], { due: number | null }>(`SELECT MIN(r.due_at) AS due FROM mail_recipients r WHERE r.recipient = ? AND r.due_at > ? AND r.delivered_at IS NULL AND ${WAITING}`)
      .get(recipient, after)
    return row?.due ?? null
  }

  hasDue(recipient: string, now: number): boolean {
    return !!this.db
      .prepare<[string, number], { one: number }>(`SELECT 1 AS one FROM mail_recipients r WHERE r.recipient = ? AND r.due_at <= ? AND r.delivered_at IS NULL AND ${WAITING} LIMIT 1`)
      .get(recipient, now)
  }

  /** Committed before a delivery is tried: a host that dies before `markDelivered` leaves a delivery that may have gone */
  markAttempt(recipient: string, ids: readonly string[], at: number): void {
    this.update('attempt_at = ?, attempts = attempts + 1', [at], recipient, ids)
  }

  /** The tool took them, in the turn `turnSeq` started or joined (null: delivered quietly outside a turn) */
  markDelivered(recipient: string, ids: readonly string[], at: number, turnSeq: number | null): void {
    this.transaction(() => {
      this.update('delivered_at = ?, last_error = NULL, given_again_at = NULL, turn_seq = ?', [at, turnSeq], recipient, ids)
      // A reminder counts once on each row it names, when it is delivered (docs/plans/mailbox.md §10.4): a row reminded after the reminder was written
      // was counted by that delivery already, so a reminder given again counts nothing
      this.db
        .prepare(
          `UPDATE mail_recipients SET reminded = reminded + 1, reminded_at = @at
            WHERE recipient = @recipient AND message_id IN (
              SELECT o.value FROM mail n, json_each(n.facts, '$.of') o
               WHERE n.id IN (SELECT value FROM json_each(@ids)) AND ${isReminder('n')}
                 AND (mail_recipients.reminded_at IS NULL OR mail_recipients.reminded_at < n.created_at))`,
        )
        .run({ at, recipient, ids: idList(ids) })
    })
  }

  /** Sets why mail waits for the person (`policy`, `loop`, `failed`, `uncertain`), or clears it with null */
  hold(recipient: string, ids: readonly string[], why: string | null): void {
    this.update('held = ?', [why], recipient, ids)
  }

  /** No longer held; an unread row waits to be delivered again, whatever was delivered of it while it was held (the person trusted its project, §7.4) */
  letGo(recipient: string, ids: readonly string[]): void {
    this.update('held = NULL, delivered_at = CASE WHEN read_at IS NULL THEN NULL ELSE delivered_at END, attempt_at = NULL, attempts = 0', [], recipient, ids)
  }

  /** The turn the rows were taken in changed (docs/plans/mailbox.md §10.6.3): `turnSeq`, or none yet (the tool holds them queued for a turn after) */
  fileInTurn(recipient: string, ids: readonly string[], turnSeq: number | null): void {
    this.update('turn_seq = ?', [turnSeq], recipient, ids)
  }

  /** Read, keeping an earlier read time */
  markRead(recipient: string, ids: readonly string[], at: number): number {
    return this.update('read_at = COALESCE(read_at, ?)', [at], recipient, ids)
  }

  /**
   * The person's Resend: held mail goes at `dueAt`. Mail held from waking a session (`policy`) goes as the mail
   * it is and is not held again (`released`); `uncertain`, `failed` and `loop` are cleared
   */
  release(recipient: string, ids: readonly string[], dueAt: number): number {
    return this.update(
      `delivered_at = CASE WHEN held = 'policy' THEN NULL ELSE delivered_at END,
       held = CASE WHEN held = 'policy' THEN 'released' ELSE NULL END, attempt_at = NULL, last_error = NULL, attempts = 0, due_at = ?`,
      [dueAt],
      recipient,
      ids,
      `held IN ${RECIPIENT_HOLDS}`,
    )
  }

  /**
   * The person's Mark done on a chain (§12): each of `ids` with a row to `recipient` is settled `done`, watched or not, unless it was withdrawn or its
   * sender is gone. A row settled `legacy` or `answered` says done from now: what the person marks is theirs to mark
   */
  closeFor(recipient: string, ids: readonly string[], at: number): number {
    return this.update(`settled = 'done', settled_at = ?, ${linkHoldEnds("'done'")}`, [at], recipient, ids, `COALESCE(settled, '') IN ('', 'legacy', 'answered')`)
  }

  /** How the person closed the chain rooted at `rootId` (`facts.closed`): the last close stands */
  markClosed(rootId: string, outcome: 'finished' | 'failed' | 'stopped' | 'dropped', at: number): void {
    this.db.prepare(`UPDATE mail SET facts = json_set(CASE WHEN json_valid(facts) THEN facts ELSE '{}' END, '$.closed', json(?)) WHERE id = ?`).run(JSON.stringify({ outcome, at }), rootId)
  }

  /** The person's Dismiss of `uncertain` or `failed` mail: never delivered, held against no one */
  dismiss(recipient: string, ids: readonly string[]): number {
    return this.update(`held = 'dismissed', attempt_at = NULL, last_error = NULL, given_again_at = NULL, attempts = 0`, [], recipient, ids, `held IN ${RECIPIENT_HOLDS}`)
  }

  /** The tool did not take them: tried again at `retryAt`, the error kept for the Inbox */
  failedTry(recipient: string, ids: readonly string[], error: string, retryAt: number): void {
    this.update('attempt_at = NULL, last_error = ?, due_at = ?', [error, retryAt], recipient, ids)
  }

  /** A try not made after all: the attempt is taken back and counts for nothing */
  takeBack(recipient: string, ids: readonly string[]): void {
    this.update('attempt_at = NULL, attempts = MAX(attempts - 1, 0)', [], recipient, ids, 'delivered_at IS NULL')
  }

  /** How many times the most-tried of these was attempted */
  attemptsOf(recipient: string, ids: readonly string[]): number {
    const row = this.db
      .prepare<[string, string], { n: number | null }>(`SELECT MAX(attempts) AS n FROM mail_recipients WHERE recipient = ? AND message_id IN (SELECT value FROM json_each(?))`)
      .get(recipient, idList(ids))
    return row?.n ?? 0
  }

  /**
   * A delivery the tool failed late: the rows that delivery marked delivered at `deliveredAt` are unread and undelivered again, unless held since.
   * `again`: a task a turn took in while it ran, given again at rest (#2369): due at `at`, marked `given_again_at` (`RecipientRow.givenAgainAt`),
   * unless settled since. Returns the ids put back
   */
  undeliver(recipient: string, ids: readonly string[], deliveredAt: number, again?: { at: number }): string[] {
    const where = `recipient = ? AND delivered_at = ? AND (held IS NULL OR held = 'released')${again ? ' AND settled IS NULL' : ''} AND message_id IN (SELECT value FROM json_each(?))`
    const args: [string, number, string] = [recipient, deliveredAt, idList(ids)]
    const set = again ? `, attempt_at = NULL, given_again_at = ?, due_at = ?` : ''
    return this.transaction(() => {
      const put = this.db.prepare<[string, number, string], { message_id: string }>(`SELECT message_id FROM mail_recipients WHERE ${where}`).all(...args).map((r) => r.message_id)
      this.db.prepare(`UPDATE mail_recipients SET delivered_at = NULL, read_at = NULL, turn_seq = NULL${set} WHERE ${where}`).run(...(again ? [again.at, again.at, ...args] : args))
      return put
    })
  }

  /** A delivery that may have gone and may not: held until the person says */
  markUncertain(recipient: string, ids: readonly string[]): void {
    this.update(`held = 'uncertain', attempt_at = NULL`, [], recipient, ids)
  }

  /** A delivery that may have gone, of mail that starts no work: tried again, its next frame saying it may be a repeat */
  markMaybeRepeated(recipient: string, ids: readonly string[], dueAt: number): void {
    this.update(`attempt_at = NULL, last_error = 'maybe_repeated', due_at = ?`, [dueAt], recipient, ids)
  }

  /** Deliveries tried and not known to have gone: what a host that starts finds a previous one left */
  interrupted(): RecipientRow[] {
    return this.rows(`r.attempt_at IS NOT NULL AND r.delivered_at IS NULL AND ${WAITING}`)
  }

  /** The rows held for the person to act on, the earliest due first: not one held for its link, which is its sender's */
  heldRows(): RecipientRow[] {
    return this.rows(`${HELD} AND r.held <> '${LINK_HOLD}' AND r.read_at IS NULL AND COALESCE(r.settled, '') NOT IN ('withdrawn', 'gone') ORDER BY r.due_at, r.message_id, r.recipient`)
  }

  /** The rows held for their link (`LINK_HOLD`), of `sender`'s mail or everyone's, with their messages, oldest first */
  heldForLink(sender?: string): PendingRow[] {
    const where = `r.held = '${LINK_HOLD}' AND r.settled IS NULL${sender === undefined ? '' : ' AND m.sender = ?'} ORDER BY m.created_at, m.id`
    return this.withMessages(sender === undefined ? this.rows(where) : this.rows(where, sender))
  }

  /** Every row held `policy`, with its message's `sender_project`: what the person's trust or Dismiss acts on (§7.4) */
  heldPolicy(): { row: RecipientRow; senderProject: string | null }[] {
    return this.withMessages(this.rows(`r.held = 'policy' ORDER BY m.created_at, m.id, r.recipient`)).map((p) => ({ row: p.row, senderProject: p.message.senderProject }))
  }

  /** The person's Dismiss of a project's held mail (§7.4): these `policy` rows go, and each message left with no row. Returns the rows deleted */
  deleteHeld(rows: readonly RowKey[]): number {
    return this.transaction(() => {
      const del = this.db.prepare(`DELETE FROM mail_recipients WHERE message_id = ? AND recipient = ? AND held = 'policy'`)
      let n = 0
      for (const r of rows) n += del.run(r.messageId, r.recipient).changes
      this.dropOrphans(rows.map((r) => r.messageId))
      return n
    })
  }

  /** Rows that have served (the refused records of a project that was trusted or dismissed, §7.4): deleted, and each message left with no row */
  deleteRows(rows: readonly RowKey[]): number {
    return this.transaction(() => {
      const del = this.db.prepare(`DELETE FROM mail_recipients WHERE message_id = ? AND recipient = ?`)
      let n = 0
      for (const r of rows) n += del.run(r.messageId, r.recipient).changes
      this.dropOrphans(rows.map((r) => r.messageId))
      return n
    })
  }

  // ── Settling and waiting ──

  /**
   * Settles watched rows not settled yet: one recipient's, or every row of the message with `'all'` (no address). A row moved from an older build
   * (`legacy`) is answered or marked done too: its recipient's act ends it as it would have there (§6.3). A row held for its link is
   * held no more (`linkHoldEnds`). Returns how many
   */
  settle(messageId: string, recipient: string, how: Settled, at: number, answerId?: string): number {
    return this.db
      .prepare(
        `UPDATE mail_recipients SET settled = @how, settled_at = @at, answer_id = COALESCE(@answerId, answer_id), ${linkHoldEnds('@how')}
          WHERE message_id = @messageId AND (@recipient = 'all' OR recipient = @recipient)
            AND (settled IS NULL OR (settled = 'legacy' AND @how IN ('answered', 'done')))
            AND EXISTS (SELECT 1 FROM mail m WHERE m.id = @messageId AND ${WATCHED})`,
      )
      .run({ messageId, recipient, how, at, answerId: answerId ?? null }).changes
  }

  /** The recipient's answer is held for the person: the row keeps it and stays open (D8) */
  answerHeld(messageId: string, recipient: string, answerId: string): void {
    this.db.prepare(`UPDATE mail_recipients SET answer_id = ? WHERE message_id = ? AND recipient = ? AND COALESCE(settled, 'legacy') = 'legacy'`).run(answerId, messageId, recipient)
  }

  /** A held answer was dismissed: the rows it was to settle are open again. Returns how many */
  answerDropped(answerId: string): number {
    return this.db.prepare(`UPDATE mail_recipients SET answer_id = NULL WHERE answer_id = ? AND COALESCE(settled, 'legacy') = 'legacy'`).run(answerId).changes
  }

  /**
   * The task rows whose cause is `causeId` still open (not settled, not held, not released by a stop): the work handed on in that task (§9.4), whose
   * answer the task waits for (docs/plans/mailbox.md §10.6.3)
   */
  handedOn(causeId: string): { messageId: string; sender: string; recipient: string }[] {
    return this.db
      .prepare<[string], { message_id: string; sender: string; recipient: string }>(
        `SELECT r.message_id, m.sender, r.recipient FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE m.cause_id = ? AND m.kind = 'task' AND r.settled IS NULL AND r.released_at IS NULL AND (r.held IS NULL OR r.held = 'released') ORDER BY m.created_at, m.id`,
      )
      .all(causeId)
      .map((r) => ({ messageId: r.message_id, sender: r.sender, recipient: r.recipient }))
  }

  /**
   * Whether session `ownerId` gave session `childId` a task, still open, while it worked on a task it was given that is still open (`cause_id`, §9.4): the
   * child does the work `ownerId` owes its own giver, and its report is what finishes that task (#1932). The cause must be a task, as `handedOnFrom`
   * reads it: a report, notice or message that started the turn is never watched, so its row never settles. From the two sessions' ids alone
   */
  carriesUpstream(ownerId: string, childId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM mail m JOIN mail_recipients r ON r.message_id = m.id
            WHERE m.kind = 'task' AND m.sender LIKE ? AND r.recipient LIKE ? AND r.settled IS NULL AND m.cause_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM mail c JOIN mail_recipients up ON up.message_id = c.id WHERE c.id = m.cause_id AND c.kind = 'task' AND up.recipient LIKE ? AND up.settled IS NULL) LIMIT 1`,
        )
        .get(`session:%/${ownerId}`, `session:%/${childId}`, `session:%/${ownerId}`) !== undefined
    )
  }

  /**
   * The needsReply rows to `recipient` with no answer, not settled or moved from an older build (`legacy`): what waits for its reply (S6). `asked`:
   * only the questions its session `from` marked as one (`facts.question`) at `since` or later that reached `recipient` or wait to (not held for
   * the person): what holds a turn's end's report to that giver (#2348, `answerAtRest`)
   */
  unansweredTo(recipient: string, asked?: { from: string; since: number }): RecipientRow[] {
    const unanswered = `r.recipient = ? AND m.needs_reply = 1 AND r.answer_id IS NULL AND COALESCE(r.settled, 'legacy') = 'legacy'`
    if (!asked) return this.rows(`${unanswered} ORDER BY m.created_at, m.id`, recipient)
    return this.rows(
      `${unanswered} AND m.sender = ? AND m.created_at >= ? AND (r.held IS NULL OR r.held = 'released') AND json_valid(m.facts) AND json_extract(m.facts, '$.question') = 1
       ORDER BY m.created_at, m.id`,
      recipient,
      asked.from,
      asked.since,
    )
  }

  /** The rows delivered to `recipient` in its turn `turnSeq`, settled or not, with their messages, oldest first */
  inTurn(recipient: string, turnSeq: number): PendingRow[] {
    return this.withMessages(this.rows(`r.recipient = ? AND r.turn_seq = ? ORDER BY m.created_at, m.id`, recipient, turnSeq))
  }

  /** The watched rows to `recipient` not settled */
  watchedTo(recipient: string): RecipientRow[] {
    return this.rows(`r.recipient = ? AND r.settled IS NULL AND ${WATCHED} ORDER BY m.created_at, m.id`, recipient)
  }

  /** The watched rows of `sender`'s messages not settled */
  watchedFrom(sender: string): RecipientRow[] {
    return this.rows(`m.sender = ? AND r.settled IS NULL AND ${WATCHED} ORDER BY m.created_at, m.id, r.recipient`, sender)
  }

  /** Centralu stops watching a row for its recipient, once: a row already released is left alone. Returns whether it was released now */
  markReleased(messageId: string, recipient: string, at: number, why: ReleaseWhy): boolean {
    return (
      this.db
        .prepare(`UPDATE mail_recipients SET released_at = ?, released_why = ?, given_again_at = NULL WHERE message_id = ? AND recipient = ? AND released_at IS NULL`)
        .run(at, why, messageId, recipient).changes > 0
    )
  }

  /** The sender was told what became of these rows: released (D25), or held for their link too long to go by itself (`MailAcross.retryOwed`) */
  markTold(rows: readonly RowKey[], at: number): void {
    const told = this.db.prepare(`UPDATE mail_recipients SET told_at = ? WHERE message_id = ? AND recipient = ? AND told_at IS NULL`)
    this.transaction(() => {
      for (const r of rows) told.run(at, r.messageId, r.recipient)
    })
  }

  // ── Across a link (#2067 item 2, docs/plans/linked-mail.md §6) ──

  /** Whether `sender` ever sent a message to an address that starts with `prefix` (a linked machine's sessions, `session:<hub>/<machine>.`) */
  sentToward(sender: string, prefix: string): boolean {
    return (
      this.db
        .prepare<[string, string], { one: number }>(`SELECT 1 AS one FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE m.sender = ? AND r.recipient LIKE ? ESCAPE '\\' LIMIT 1`)
        .get(sender, likePrefix(prefix)) !== undefined
    )
  }

  /**
   * The open tasks given after `since` to addresses that start with `prefix` (a linked machine's sessions, `session:<hub>/<machine>.`), oldest first,
   * at most `limit` (#2289). Not one held for its link: it never went, so the machine cannot have it
   */
  openTasksToward(prefix: string, since: number, limit: number): string[] {
    return this.db
      .prepare<[string, number, number], { id: string }>(
        `SELECT m.id FROM mail m JOIN mail_recipients r ON r.message_id = m.id
          WHERE m.kind = 'task' AND r.recipient LIKE ? ESCAPE '\\' AND r.settled IS NULL AND r.released_at IS NULL AND COALESCE(r.held, '') <> '${LINK_HOLD}' AND m.created_at > ?
          ORDER BY m.created_at, m.id LIMIT ?`,
      )
      .all(likePrefix(prefix), since, limit)
      .map((r) => r.id)
  }

  /**
   * The rows of messages that crossed a link, with each message's sender: a row whose recipient or whose message's sender is
   * on another host (`session:<other host>/…`, or this host's id with a dotted session id: a linked machine's session as a
   * hub names it). Only those still open, or settled or released since `since`: what the other side may not have heard yet
   */
  acrossRows(ownHost: string, since: number): (RecipientRow & { sender: string })[] {
    const own = `session:${ownHost}/%`
    const dotted = `session:${ownHost}/%.%`
    const foreign = (x: string) => `(${x} LIKE 'session:%' AND (${x} NOT LIKE @own OR ${x} LIKE @dotted))`
    return this.db
      .prepare<{ own: string; dotted: string; since: number }, RecipientSql & { sender: string }>(
        `SELECT r.*, m.sender AS sender FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE (${foreign('r.recipient')} OR ${foreign('m.sender')})
            AND (r.settled IS NULL OR r.settled_at >= @since OR r.released_at >= @since)
          ORDER BY m.created_at, m.id`,
      )
      .all({ own, dotted, since })
      .map((r) => ({ ...toRecipient(r), sender: r.sender }))
  }

  /**
   * What the other side of a link knows of a row of a message that crossed, merged forward only (§6). `copy`: this host
   * sent the message and keeps a copy, and takes from the recipient's host when it was delivered and read, how it was
   * settled and with which answer, and its release, which the recipient's host already told the sender of. `recipient`:
   * the row is this host's own recipient's, and takes only a withdrawal, which is the sender's to make. Returns whether
   * anything changed
   */
  mergeAcross(
    row: { messageId: string; recipient: string; deliveredAt: number | null; readAt: number | null; settled: string | null; settledAt: number | null; answerId: string | null; releasedAt: number | null; releasedWhy: string | null },
    side: 'copy' | 'recipient',
  ): boolean {
    if (side === 'recipient') {
      if (row.settled !== 'withdrawn') return false
      return this.settle(row.messageId, row.recipient, 'withdrawn', row.settledAt ?? Date.now()) > 0
    }
    return (
      this.db
        .prepare(
          `UPDATE mail_recipients SET
             delivered_at = COALESCE(@deliveredAt, delivered_at),
             read_at = COALESCE(read_at, @readAt),
             settled = COALESCE(settled, @settled), ${linkHoldEnds('COALESCE(settled, @settled)')},
             settled_at = CASE WHEN settled IS NULL THEN @settledAt ELSE settled_at END,
             answer_id = COALESCE(answer_id, @answerId),
             released_at = COALESCE(released_at, @releasedAt),
             released_why = COALESCE(released_why, @releasedWhy),
             told_at = CASE WHEN told_at IS NULL AND @releasedAt IS NOT NULL THEN @releasedAt ELSE told_at END
           WHERE message_id = @messageId AND recipient = @recipient
             AND (delivered_at IS NOT @deliveredAt AND @deliveredAt IS NOT NULL
               OR read_at IS NULL AND @readAt IS NOT NULL
               OR settled IS NULL AND @settled IS NOT NULL
               OR answer_id IS NULL AND @answerId IS NOT NULL
               OR released_at IS NULL AND @releasedAt IS NOT NULL)`,
        )
        .run(row).changes > 0
    )
  }

  // ── Cover (§10.3) ──

  /**
   * A row that spares `r` a reminder (D23): of a watched message or task its recipient sent after `r` was delivered, whose cause
   * is null or the starter of the turn `r` was delivered in, not settled, held or released. A task's open row is what it owes
   * (§10.6.3), so it covers while it is open. Null when there is none
   */
  covering(r: RecipientRow): RecipientRow | null {
    if (r.deliveredAt === null) return null
    const party = parseAddress(r.recipient)
    const starter =
      r.turnSeq !== null && party?.kind === 'session'
        ? (this.db.prepare<[string, number], { s: string | null }>(`SELECT starter_id AS s FROM mail_turns WHERE session_id = ? AND turn_seq = ?`).get(party.sessionId, r.turnSeq)?.s ?? null)
        : null
    return (
      this.rows(
        `m.sender = ? AND m.created_at > ? AND (m.cause_id IS NULL OR m.cause_id = ?) AND ${WATCHED}
           AND r.settled IS NULL AND r.released_at IS NULL AND (r.held IS NULL OR r.held = 'released')
         ORDER BY m.created_at, m.id, r.recipient LIMIT 1`,
        r.recipient,
        r.deliveredAt,
        starter,
      )[0] ?? null
    )
  }

  /**
   * The rows to `recipient` the unanswered reminder watches (docs/plans/mailbox.md §10.2): of a message that needs a reply, delivered, and neither
   * settled (an older build's `legacy` row is), released, answered by a held answer nor held. Oldest first
   */
  awaitingAnswer(recipient: string): RecipientRow[] {
    return this.rows(`r.recipient = ? AND ${AWAITING} ORDER BY r.delivered_at, m.id`, recipient)
  }

  /** The sessions with a row the unanswered reminder watches (`awaitingAnswer`), as addresses */
  awaitingRecipients(): string[] {
    return this.db
      .prepare<[], { recipient: string }>(
        `SELECT DISTINCT r.recipient FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.recipient LIKE 'session:%' AND ${AWAITING}`,
      )
      .all()
      .map((r) => r.recipient)
  }

  /** The senders of rows released for `why` and not told yet (D25): those the reminder's sweep tells, each once its follow-up budget allows */
  untoldSenders(why: readonly ReleaseWhy[]): string[] {
    return this.db
      .prepare<[string], { sender: string }>(
        `SELECT DISTINCT m.sender FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.released_at IS NOT NULL AND r.told_at IS NULL AND r.released_why IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(why))
      .map((r) => r.sender)
  }

  // ── Guards and counts ──

  /** Messages `sender` sent since `since`: the post rate (§7.5), read from `mail_sender` */
  postsSince(sender: string, since: number): number {
    return this.count(`SELECT COUNT(*) AS n FROM mail WHERE sender = ? AND created_at >= ?`, sender, since)
  }

  /**
   * What the mail between `a` and `b` set going since `since` (the pair's warning, §7.5): the turns of one that a session's message started and that
   * carried the other's mail, and each task of one that joined a turn of the other's it did not start (docs/plans/mailbox.md §10.6.3: a task joins a
   * running turn, where it started a turn of its own before). A turn the person started, by their words or their message, counts toward no warning
   * (Q-M3a-12); a task that joined it does
   */
  pairTurnsSince(a: string, b: string, since: number): number {
    const pair = `((r.recipient = @a AND m.sender = @b) OR (r.recipient = @b AND m.sender = @a)) AND r.turn_seq IS NOT NULL AND r.delivered_at >= @since`
    const turnOf = `r.recipient LIKE 'session:%/' || t.session_id AND t.turn_seq = r.turn_seq`
    return this.count(
      `SELECT (SELECT COUNT(DISTINCT r.recipient || ':' || r.turn_seq) FROM mail_recipients r JOIN mail m ON m.id = r.message_id
                WHERE ${pair} AND EXISTS (SELECT 1 FROM mail_turns t JOIN mail s ON s.id = t.starter_id
                                           WHERE ${turnOf} AND t.started_by = 'mail' AND s.sender LIKE 'session:%'))
            + (SELECT COUNT(*) FROM mail_recipients r JOIN mail m ON m.id = r.message_id
                WHERE ${pair} AND m.kind = 'task' AND NOT EXISTS (SELECT 1 FROM mail_turns t WHERE ${turnOf} AND t.starter_id = m.id)) AS n`,
      { a, b, since },
    )
  }

  /** Whether `sender` sent `recipient` this very text since `since` (the repeat guard, §7.5) */
  sameBody(sender: string, recipient: string, body: string, since: number): boolean {
    return (
      this.count(
        `SELECT COUNT(*) AS n FROM mail m JOIN mail_recipients r ON r.message_id = m.id
          WHERE m.sender = ? AND r.recipient = ? AND m.body = ? AND m.created_at >= ?`,
        sender,
        recipient,
        body,
        since,
      ) > 0
    )
  }

  /**
   * Requests from `senders` to the Assistant since `since` (§7.6): their messages and tasks with a row to it, leaving
   * out a reply to a needsReply message or a task the Assistant sent that sender, and a clarification (`facts.clarifies`)
   */
  requestsSince(senders: readonly string[], assistant: string, since: number): number {
    return this.count(
      `SELECT COUNT(*) AS n FROM mail m
        WHERE m.sender IN (SELECT value FROM json_each(@senders)) AND m.kind IN ('message', 'task') AND m.created_at >= @since
          AND EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.recipient = @assistant)
          AND NOT (json_valid(m.facts) AND COALESCE(json_type(m.facts, '$.clarifies'), '') = 'text')
          AND NOT EXISTS (SELECT 1 FROM mail t JOIN mail_recipients tr ON tr.message_id = t.id AND tr.recipient = m.sender
                           WHERE t.id = m.reply_to AND t.sender = @assistant AND (t.needs_reply = 1 OR t.kind = 'task'))`,
      { senders: idList(senders), assistant, since },
    )
  }

  /**
   * Centralu's follow-ups to `recipient` (reminders and unanswered notices): those waiting to be delivered, and those delivered since `since` (D24). One
   * read without a delivery (a reminder dropped as settled, `mail read`) waits for nothing and woke nothing, so it is neither
   */
  followUpsTo(recipient: string, since: number): RecipientRow[] {
    return this.rows(
      `r.recipient = ? AND m.kind = 'notice' AND m.sender = 'centralu'
         AND json_valid(m.facts) AND (json_type(m.facts, '$.reminder') IS NOT NULL OR json_type(m.facts, '$.unanswered') IS NOT NULL)
         AND ((r.delivered_at IS NULL AND r.read_at IS NULL) OR r.delivered_at >= ?)
       ORDER BY m.created_at, m.id`,
      recipient,
      since,
    )
  }

  /** The rows of `sender`'s needsReply messages and tasks released and not yet told (D25) */
  releasedUntold(sender: string): RecipientRow[] {
    return this.rows(`m.sender = ? AND ${WATCHED} AND r.released_at IS NOT NULL AND r.told_at IS NULL ORDER BY m.created_at, m.id, r.recipient`, sender)
  }

  /** The records of delegations refused for `projectId` (§7.4), or for every project when none is given, each with the caller it went to */
  refusedRecords(projectId?: string): PendingRow[] {
    return this.withMessages(
      this.rows(
        `m.sender = 'centralu' AND m.kind = 'notice' AND json_valid(m.facts) AND json_extract(m.facts, '$.refused.projectId') IS NOT NULL AND (@project IS NULL OR json_extract(m.facts, '$.refused.projectId') = @project)
         ORDER BY r.recipient, m.created_at, m.id`,
        { project: projectId ?? null },
      ),
    )
  }

  // ── Handoff and trash (§7.7) ──

  /**
   * A handoff: `from`'s rows that are watched and not settled, or not read (settled or not: a moved `legacy` row too),
   * go to `to`, in `scope`. A row not read is delivered
   * afresh, with the holds about `from`'s delivery let go. Its reminders were `from`'s: their count and clock start again at `to` (docs/plans/mailbox.md §10.11). When `to` already has a row for the message, or sent it, `to`'s
   * side stays as it is: `from`'s row is deleted, or (for `to`'s own message) left. `only`: of those, these messages alone. Returns the ids of the messages moved
   */
  moveRows(from: string, to: string, scope: HandOverScope, only?: readonly string[]): string[] {
    return this.transaction(() => {
      const ids = this.movable(from, to, scope).filter((id) => !only || only.includes(id))
      this.db
        .prepare(
          `UPDATE OR IGNORE mail_recipients SET recipient = @to, turn_seq = NULL, reminded = 0, reminded_at = NULL,
             delivered_at = CASE WHEN read_at IS NULL THEN NULL ELSE delivered_at END,
             attempt_at = CASE WHEN read_at IS NULL THEN NULL ELSE attempt_at END,
             attempts = CASE WHEN read_at IS NULL THEN 0 ELSE attempts END,
             last_error = CASE WHEN read_at IS NULL THEN NULL ELSE last_error END, given_again_at = NULL,
             held = CASE WHEN read_at IS NULL AND held IN ${RECIPIENT_HOLDS} THEN NULL ELSE held END
           WHERE recipient = @from AND message_id IN (SELECT value FROM json_each(@ids))`,
        )
        .run({ from, to, ids: idList(ids) })
      this.db.prepare(`DELETE FROM mail_recipients WHERE recipient = ? AND message_id IN (SELECT value FROM json_each(?))`).run(from, idList(ids))
      for (const id of ids) this.carryRelease(id, from, to)
      return ids
    })
  }

  /**
   * The ids of the messages a handoff would move, in the order sent: what `moveRows` moves, read only (the archive's preview, §7.7). Not Centralu's
   * reminders to `from`: they name how long `from` left the messages, and the heir's own come on its own clock
   */
  movable(from: string, to: string, scope: HandOverScope): string[] {
    const inScope =
      scope === 'all'
        ? '1'
        : `(m.sender IN (SELECT value FROM json_each(@senders)) OR (json_valid(m.facts) AND json_extract(m.facts, '$.about.session') IN (SELECT value FROM json_each(@senders))))`
    return this.db
      .prepare<{ from: string; to: string; senders: string }, { id: string }>(
        `SELECT r.message_id AS id FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.recipient = @from AND ((r.settled IS NULL AND ${WATCHED}) OR r.read_at IS NULL) AND m.sender <> @to AND ${inScope} AND NOT ${isReminder('m')}
          ORDER BY m.created_at, m.id`,
      )
      .all({ from, to, senders: idList(scope === 'all' ? [] : scope.senders) })
      .map((r) => r.id)
  }

  /**
   * The Assistant's role is `to`'s (§7.7): rows sent to the role (`isRoleVia`) and held by any other session (trashed, deleted, or
   * replaced), watched and not settled or not delivered, or moved from an older build unread (held or not, §6.3), go to `to` and are delivered afresh, read or not, their reminders counted again. A row `to` already has stays. Returns the
   * message ids moved
   */
  moveRole(to: string): string[] {
    return this.transaction(() => {
      const rows = this.rows(
        `r.recipient <> ? AND r.via IN ${ROLE_VIAS} AND ((r.settled IS NULL AND ${WATCHED}) OR (r.delivered_at IS NULL AND ${WAITING}) OR (r.settled = 'legacy' AND r.read_at IS NULL))
          ORDER BY m.created_at, m.id`,
        to,
      )
      const move = this.db.prepare(
        `UPDATE OR IGNORE mail_recipients SET recipient = ?, delivered_at = NULL, read_at = NULL, attempt_at = NULL, turn_seq = NULL, attempts = 0, last_error = NULL, given_again_at = NULL, reminded = 0, reminded_at = NULL,
           held = CASE WHEN held IN ${RECIPIENT_HOLDS} THEN NULL ELSE held END
         WHERE message_id = ? AND recipient = ?`,
      )
      const drop = this.db.prepare(`DELETE FROM mail_recipients WHERE message_id = ? AND recipient = ?`)
      for (const r of rows) {
        move.run(to, r.messageId, r.recipient)
        drop.run(r.messageId, r.recipient)
        this.carryRelease(r.messageId, r.recipient, to)
      }
      return rows.map((r) => r.messageId)
    })
  }

  /**
   * A row moved from `from` to `to` keeps an older build's person's release (`facts.releasedTo`, §6.3): released is never held again, whoever
   * holds the row now
   */
  private carryRelease(messageId: string, from: string, to: string): void {
    this.db
      .prepare(
        `UPDATE mail SET facts = json_set(facts, '$.releasedTo', (SELECT json_group_array(CASE WHEN value = @from THEN @to ELSE value END) FROM json_each(mail.facts, '$.releasedTo')))
          WHERE id = @messageId AND json_valid(facts) AND json_type(facts, '$.releasedTo') = 'array'
            AND EXISTS (SELECT 1 FROM json_each(mail.facts, '$.releasedTo') WHERE value = @from)`,
      )
      .run({ messageId, from, to })
  }

  /** The trash was emptied of `address`: its rows and watches go, and each message left with no row but the person's own. Returns the rows deleted */
  purgeParty(address: string): number {
    return this.transaction(() => {
      const ids = this.db.prepare<[string], { id: string }>(`SELECT message_id AS id FROM mail_recipients WHERE recipient = ?`).all(address).map((r) => r.id)
      const n = this.db.prepare(`DELETE FROM mail_recipients WHERE recipient = ?`).run(address).changes
      // Its watches go with its mail (docs/plans/mailbox.md §18.4)
      this.deleteWatchesOf(address)
      // The person's own words stay in their window, sent to nobody kept (§12)
      this.dropOrphans(ids, { keepPerson: true })
      return n
    })
  }

  // ── Retention (§6.4) ──

  /**
   * Plain batched deletes, one transaction each. A message something waits on (a watched row open, a row undelivered, a
   * row held) is kept up to `waitingMs`; any other goes after `settledMs`, and a notice every recipient read after `readNoticeMs`
   */
  sweep(now: number, limits: Partial<MailboxSweepLimits> = {}): { messages: number } {
    const l = { ...MAILBOX_RETENTION, ...limits }
    const waits = `EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND (
        (r.settled IS NULL AND r.released_at IS NULL AND ${WATCHED})
        OR (r.delivered_at IS NULL AND ${WAITING})
        OR (${HELD})))`
    const unread = `EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.read_at IS NULL)`
    const pick = this.db.prepare<{ waiting: number; settled: number; notice: number; batch: number }, { id: string }>(
      `SELECT m.id FROM mail m
        WHERE m.created_at <= @waiting
           OR (m.created_at <= @settled AND NOT ${waits})
           OR (m.kind = 'notice' AND m.created_at <= @notice AND NOT ${waits} AND NOT ${unread})
        ORDER BY m.created_at LIMIT @batch`,
    )
    let messages = 0
    for (;;) {
      const n = this.transaction(() => {
        const ids = idList(pick.all({ waiting: now - l.waitingMs, settled: now - l.settledMs, notice: now - l.readNoticeMs, batch: l.batch }).map((r) => r.id))
        this.db.prepare(`DELETE FROM mail_recipients WHERE message_id IN (SELECT value FROM json_each(?))`).run(ids)
        return this.db.prepare(`DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?))`).run(ids).changes
      })
      messages += n
      if (n === 0) break
    }
    // An ended watch is kept as long as a read notice (§18.4)
    this.db.prepare(`DELETE FROM mail_watches WHERE state <> 'active' AND ended_at <= ?`).run(now - l.readNoticeMs)
    return { messages }
  }

  // ── Turns (`mail_turns`, read and written by `MailTurns`, M3a) ──

  /**
   * A turn begins: its work message and the message that started it (§8.2 step 6), and `thread_id` NULL. An older build
   * serving the same store writes `thread_id` and leaves these two NULL; each reads only its own columns (§6.2)
   */
  startTurn(t: Omit<TurnRecord, 'endedAt' | 'outcome'>): void {
    this.db
      .prepare(`INSERT INTO mail_turns (session_id, turn_seq, thread_id, message_id, starter_id, started_by, started_at) VALUES (?, ?, NULL, ?, ?, ?, ?)`)
      .run(t.sessionId, t.turnSeq, t.messageId, t.starterId, t.startedBy, t.startedAt)
  }

  /** Whose the open turn is and what it is the work of, decided again in place (#1639, `MailTurns.restate`) */
  restateTurn(sessionId: string, turnSeq: number, t: Pick<TurnRecord, 'messageId' | 'starterId' | 'startedBy'>): void {
    this.db
      .prepare(`UPDATE mail_turns SET message_id = ?, starter_id = ?, started_by = ? WHERE session_id = ? AND turn_seq = ? AND ended_at IS NULL`)
      .run(t.messageId, t.starterId, t.startedBy, sessionId, turnSeq)
  }

  /** The session's turn `turnSeq`, ended or not, or null */
  turn(sessionId: string, turnSeq: number): TurnRecord | null {
    const row = this.db.prepare<[string, number], TurnSql>(`SELECT * FROM mail_turns WHERE session_id = ? AND turn_seq = ?`).get(sessionId, turnSeq)
    return row ? toTurnRecord(row) : null
  }

  /**
   * Centralu's notices that no delivery has begun to give whose fact `fact` is `value` (any value when null): a card's in a session (`$.card.session`,
   * mailbox.md §10.6.4), a watch's (`$.watch.id`, §18.5) or the folder move's (`$.folderMove`), taken back once the card, the watch or the wait no longer stands
   */
  undeliveredNotices(fact: '$.card.session' | '$.watch.id' | '$.folderMove', value: string | null): PendingRow[] {
    const of = `json_extract(m.facts, '${fact}')`
    return this.withMessages(this.rows(`m.sender = 'centralu' AND m.kind = 'notice' AND r.delivered_at IS NULL AND r.attempt_at IS NULL AND json_valid(m.facts) AND ${of} = COALESCE(?, ${of}) ORDER BY m.created_at, m.id`, value))
  }

  /** The number of the session's last turn that ended (a canceled delivery is no turn), 0 for none: a session watch's baseline (§18.3) */
  lastEndedTurn(sessionId: string): number {
    return this.count(`SELECT COALESCE(MAX(turn_seq), 0) AS n FROM mail_turns WHERE session_id = ? AND ended_at IS NOT NULL AND COALESCE(outcome, '') <> 'canceled'`, sessionId)
  }

  // ── Watches (`mail_watches`, read and written by `Watches`, docs/plans/mailbox.md §18.4) ──

  /** Writes the watch as given, a new one or one changed */
  saveWatch(w: WatchRow): void {
    this.db
      .prepare(
        `INSERT INTO mail_watches (id, owner, source, target, spec, note, state, last_key, fired_count, created_at, expires_at, next_at, ended_at, ended_by)
         VALUES (@id, @owner, @source, @target, @spec, @note, @state, @lastKey, @firedCount, @createdAt, @expiresAt, @nextAt, @endedAt, @endedBy)
         ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, target = excluded.target, spec = excluded.spec, note = excluded.note, state = excluded.state,
           last_key = excluded.last_key, fired_count = excluded.fired_count, expires_at = excluded.expires_at, next_at = excluded.next_at,
           ended_at = excluded.ended_at, ended_by = excluded.ended_by`,
      )
      .run(w)
  }

  watch(id: string): WatchRow | undefined {
    return this.watchRows(`id = @id`, { id })[0]
  }

  /** The active watches, of an owner, on a target, or due by a time, oldest first */
  activeWatches(by: { owner?: string; target?: string; dueBy?: number } = {}): WatchRow[] {
    return this.watchRows(
      `state = 'active' AND (@owner IS NULL OR owner = @owner) AND (@target IS NULL OR target = @target) AND (@due IS NULL OR next_at <= @due)`,
      { owner: by.owner ?? null, target: by.target ?? null, due: by.dueBy ?? null },
    )
  }

  /** The owner's watches go with it (a session deleted) */
  deleteWatchesOf(owner: string): number {
    return this.db.prepare(`DELETE FROM mail_watches WHERE owner = ?`).run(owner).changes
  }

  /** The watch firings `owner` was sent since `since`, its quiet notices apart: what the person's warning counts (§18.7) */
  watchFiringsSince(owner: string, since: number): number {
    return this.count(
      `SELECT COUNT(*) AS n FROM mail m JOIN mail_recipients r ON r.message_id = m.id
        WHERE m.sender = 'centralu' AND r.recipient = ? AND m.created_at >= ? AND json_valid(m.facts) AND json_type(m.facts, '$.watch') IS NOT NULL
          AND COALESCE(json_extract(m.facts, '$.quiet'), 0) = 0`,
      owner,
      since,
    )
  }

  private watchRows(where: string, args: Record<string, unknown>): WatchRow[] {
    return this.db
      .prepare<Record<string, unknown>, WatchSql>(`SELECT * FROM mail_watches WHERE ${where} ORDER BY created_at, id`)
      .all(args)
      .map((r) => ({ id: r.id, owner: r.owner, source: r.source, target: r.target, spec: r.spec, note: r.note, state: r.state, lastKey: r.last_key, firedCount: r.fired_count, createdAt: r.created_at, expiresAt: r.expires_at, nextAt: r.next_at, endedAt: r.ended_at, endedBy: r.ended_by }))
  }

  nextTurnSeq(sessionId: string): number {
    return this.count(`SELECT COALESCE(MAX(turn_seq), 0) + 1 AS n FROM mail_turns WHERE session_id = ?`, sessionId)
  }

  /** Turns no host recorded an end of: what a host that starts finds the last one left (`MailTurns.closeStale`) */
  openTurns(): TurnRecord[] {
    return this.db.prepare<[], TurnSql>(`SELECT * FROM mail_turns WHERE ended_at IS NULL`).all().map(toTurnRecord)
  }

  endTurn(sessionId: string, turnSeq: number, at: number, outcome: string): void {
    this.db.prepare(`UPDATE mail_turns SET ended_at = ?, outcome = ? WHERE session_id = ? AND turn_seq = ? AND ended_at IS NULL`).run(at, outcome, sessionId, turnSeq)
  }

  /** How the session's turn `turnSeq` was cut, a stop's cause (`StopWhy`): no reminder follows a turn the person stopped or that failed (docs/plans/mailbox.md §10.1) */
  setTurnEndedHow(sessionId: string, turnSeq: number, how: ReleaseWhy): void {
    this.db.prepare(`UPDATE mail_turns SET ended_how = ? WHERE session_id = ? AND turn_seq = ?`).run(how, sessionId, turnSeq)
  }

  /**
   * The session's last turn that ended (a canceled delivery is no turn): who started it (`person` too for a turn the person's mail started: they spoke
   * through the Inbox), when it ended and how it was cut (`ended_how`, null for a turn that ended as turns do; a word this build does not know reads as
   * `interrupted`, a stop all the same), or null
   */
  lastTurnEnded(sessionId: string): { startedBy: string; endedAt: number; endedHow: ReleaseWhy | null } | null {
    const row = this.db
      .prepare<[string], { started_by: string; ended_at: number; ended_how: string | null; starter: string | null }>(
        `SELECT t.started_by, t.ended_at, t.ended_how, s.sender AS starter FROM mail_turns t LEFT JOIN mail s ON s.id = t.starter_id
          WHERE t.session_id = ? AND t.ended_at IS NOT NULL AND COALESCE(t.outcome, '') <> 'canceled' ORDER BY t.turn_seq DESC LIMIT 1`,
      )
      .get(sessionId)
    if (!row) return null
    const how = row.ended_how === null ? null : (RELEASE_WHY.find((w) => w === row.ended_how) ?? 'interrupted')
    return { startedBy: row.starter !== null && isPerson(row.starter) ? 'person' : row.started_by, endedAt: row.ended_at, endedHow: how }
  }

  /** When the turn the row was delivered in ended, or null: still running, or none recorded */
  turnEndOf(r: Pick<RecipientRow, 'recipient' | 'turnSeq'>): number | null {
    const party = parseAddress(r.recipient)
    if (r.turnSeq === null || party?.kind !== 'session') return null
    return this.db.prepare<[string, number], { e: number | null }>(`SELECT ended_at AS e FROM mail_turns WHERE session_id = ? AND turn_seq = ?`).get(party.sessionId, r.turnSeq)?.e ?? null
  }

  /** The running turn's work message is known only now (a delegation is written after its turn began): it is that work's, and the task started it */
  setTurnMessage(sessionId: string, turnSeq: number, messageId: string): void {
    this.db
      .prepare(`UPDATE mail_turns SET message_id = ?, starter_id = COALESCE(starter_id, ?) WHERE session_id = ? AND turn_seq = ? AND ended_at IS NULL AND message_id IS NULL`)
      .run(messageId, messageId, sessionId, turnSeq)
  }

  /**
   * Turns since `since` that mail from a session or a Centralu follow-up started (the host's warning, §7.5): `started_by = 'mail'`
   * and a starter that is a session's message, or Centralu's reminder or notice of unanswered mail. The person's words and a
   * report do not count, nor a turn whose delivery was not taken (`canceled`). One session's when `session` is given
   */
  mailStartedSince(since: number, session?: string): number {
    return this.count(`SELECT COUNT(*) AS n FROM (${MAIL_STARTED}) WHERE (@session IS NULL OR session_id = @session)`, { since, session: session ?? null })
  }

  /** When the person last started a turn of the session (their word, §7.5's pair warning), or null */
  lastPersonTurn(sessionId: string): number | null {
    return this.db.prepare<[string], { at: number | null }>(`SELECT MAX(started_at) AS at FROM mail_turns WHERE session_id = ? AND started_by = 'person'`).get(sessionId)?.at ?? null
  }

  /** When the person last wrote to `recipient`, or null */
  lastFromPerson(recipient: string): number | null {
    return (
      this.db
        .prepare<[string], { at: number | null }>(`SELECT MAX(m.created_at) AS at FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE m.sender = 'person' AND r.recipient = ?`)
        .get(recipient)?.at ?? null
    )
  }

  /**
   * The parties of watched rows not settled, as recipients or senders: whom the delivery's sweep checks are still here (`partyGone`, §7.7). A row sent
   * to the role waits for the next Assistant (`moveRole`), not for the session that held it
   */
  openParties(): string[] {
    return this.db
      .prepare<[], { a: string }>(
        `SELECT r.recipient AS a FROM mail_recipients r JOIN mail m ON m.id = r.message_id WHERE r.settled IS NULL AND COALESCE(r.via, '') NOT IN ${ROLE_VIAS} AND ${WATCHED}
         UNION SELECT m.sender FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE r.settled IS NULL AND ${WATCHED}`,
      )
      .all()
      .map((r) => r.a)
  }

  // ── Rows ──

  private toMail(r: MailSql): MailRow {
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
  private rows(where: string, ...args: unknown[]): RecipientRow[] {
    return this.db
      .prepare<unknown[], RecipientSql>(`SELECT r.* FROM mail_recipients r JOIN mail m ON m.id = r.message_id WHERE ${where}`)
      .all(...args)
      .map(toRecipient)
  }

  private messages(where: string, ...args: unknown[]): MailRow[] {
    return this.db
      .prepare<unknown[], MailSql>(`SELECT m.* FROM mail m WHERE ${where}`)
      .all(...args)
      .map((r) => this.toMail(r))
  }

  /** Each row with its message; a row whose message is gone is left out */
  private withMessages(rows: readonly RecipientRow[]): PendingRow[] {
    return rows.flatMap((row) => {
      const message = this.message(row.messageId)
      return message ? [{ row, message }] : []
    })
  }

  /** Newest first, before the message `before` when given (by time, then id); none when `before` is not stored */
  private page(where: string, key: string, opts: { before?: string; limit: number }): MailRow[] {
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
  private update(set: string, setArgs: readonly (string | number | null)[], recipient: string, ids: readonly string[], also?: string): number {
    return this.db
      .prepare(`UPDATE mail_recipients SET ${set} WHERE recipient = ?${also ? ` AND ${also}` : ''} AND message_id IN (SELECT value FROM json_each(?))`)
      .run(...setArgs, recipient, JSON.stringify(ids)).changes
  }

  private count(sql: string, ...args: unknown[]): number {
    return this.db.prepare<unknown[], { n: number }>(sql).get(...args)?.n ?? 0
  }

  /** Deletes those of `ids` no row names any more */
  private dropOrphans(ids: readonly string[], opts: { keepPerson?: boolean } = {}): void {
    this.db
      .prepare(
        `DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = mail.id)
           AND (? = 0 OR sender <> 'person')`,
      )
      .run(idList(ids), opts.keepPerson ? 1 : 0)
  }
}

/** A watch as stored (§18.4): its words as written, which `Watches` reads into its shape (mail/watches.ts) */
export type WatchRow = {
  id: string
  owner: string
  source: string
  target: string
  spec: string
  note: string
  state: string
  lastKey: string | null
  firedCount: number
  createdAt: number
  expiresAt: number
  nextAt: number | null
  endedAt: number | null
  endedBy: string | null
}
type WatchSql = {
  id: string
  owner: string
  source: string
  target: string
  spec: string
  note: string
  state: string
  last_key: string | null
  fired_count: number
  created_at: number
  expires_at: number
  next_at: number | null
  ended_at: number | null
  ended_by: string | null
}

/** A turn as this build records it (§6.1): its work message and its starter; `thread_id` is the older build's */
export type TurnRecord = { sessionId: string; turnSeq: number; messageId: string | null; starterId: string | null; startedBy: string; startedAt: number; endedAt: number | null; outcome: string | null }
type TurnSql = { session_id: string; turn_seq: number; message_id: string | null; starter_id: string | null; started_by: string; started_at: number; ended_at: number | null; outcome: string | null }
function toTurnRecord(r: TurnSql): TurnRecord {
  return { sessionId: r.session_id, turnSeq: r.turn_seq, messageId: r.message_id, starterId: r.starter_id, startedBy: r.started_by, startedAt: r.started_at, endedAt: r.ended_at, outcome: r.outcome }
}
/** The turns `mailStartedSince` counts, as a subquery over `@since` */
const MAIL_STARTED = `SELECT t.session_id, t.started_at FROM mail_turns t JOIN mail s ON s.id = t.starter_id
   WHERE t.started_by = 'mail' AND t.started_at >= @since AND COALESCE(t.outcome, '') <> 'canceled'
     AND (s.sender LIKE 'session:%' OR (s.sender = 'centralu' AND s.kind = 'notice' AND json_valid(s.facts)
          AND (json_type(s.facts, '$.reminder') IS NOT NULL OR json_type(s.facts, '$.unanswered') IS NOT NULL)))`

function toRecipient(r: RecipientSql): RecipientRow {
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
    settled: r.settled === null ? null : (SETTLED.find((s) => s === r.settled) ?? 'legacy'),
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
