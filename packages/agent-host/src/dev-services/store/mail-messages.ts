import { HELD, ROLE_VIA, WAITING, WATCHED, idList, owedRow, type MailSql, type MailTable } from './mail-table.js'
import { MAILBOX_RETENTION, MailConflict, MailTargetMissing, type MailRow, type MailboxSweepLimits, type NewMail, type NewRecipient, type RecipientRow, type RowKey, type StoredMail } from './mail-shapes.js'
import type { HandledWhy, MailFacts } from './mail-facts.js'
import { oneRow } from './rows.js'

/** The messages and their rows as stored: writing, reading, and their retention (§6.4) */
export class MailMessages {
  constructor(private readonly t: MailTable) {}

  /** `ROLE_VIA`, for the mail that writes it: the mail takes the store's interface, not its code */
  readonly roleVia = ROLE_VIA

  /** Whether `e` is this store's `MailTargetMissing`, which a write throws for a reply whose target is not stored */
  isTargetMissing(e: unknown): e is MailTargetMissing {
    return e instanceof MailTargetMissing
  }

  /**
   * Stores a message and a row for each recipient. The root is `rootId` when given, else the reply target's stored root,
   * else the message's own id. A duplicate `(sender, dedupeKey)` returns the stored message with `duplicate: true` and
   * writes nothing. A taken id, a recipient listed twice, or a reply that its own chain answers throws `MailConflict`.
   * Returns the message as stored and read back (its `facts` as `factsFrom` reads them)
   */
  insert(mail: NewMail, recipients: readonly NewRecipient[]): StoredMail {
    return this.t.transaction(() => {
      if (mail.dedupeKey !== null) {
        const stored = this.t.db.prepare<[string, string], MailSql>(`SELECT * FROM mail WHERE sender = ? AND dedupe_key = ?`).get(mail.sender, mail.dedupeKey)
        if (stored) return { ...this.t.toMail(stored), duplicate: true }
      }
      if (this.t.db.prepare(`SELECT 1 FROM mail WHERE id = ?`).get(mail.id)) throw new MailConflict('id', mail.id)
      const twice = recipients.find((r, i) => recipients.findIndex((x) => x.recipient === r.recipient) !== i)
      if (twice) throw new MailConflict('recipient', twice.recipient)
      if (mail.replyTo !== null && this.answersItself(mail.id, mail.replyTo)) throw new MailConflict('cycle', mail.id)
      let rootId = mail.rootId ?? mail.id
      if (mail.rootId === undefined && mail.replyTo !== null) {
        const target = this.t.db.prepare<[string], { root_id: string }>(`SELECT root_id FROM mail WHERE id = ?`).get(mail.replyTo)
        if (!target) throw new MailTargetMissing(mail.replyTo)
        rootId = target.root_id
      }
      this.t.db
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
      const row = this.t.db.prepare(
        `INSERT INTO mail_recipients (message_id, recipient, recipient_project, via, due_at, delivered_at, read_at, held)
         VALUES (@messageId, @recipient, @recipientProject, @via, @dueAt, @deliveredAt, @readAt, @held)`,
      )
      for (const r of recipients) {
        row.run({ messageId: mail.id, recipient: r.recipient, dueAt: r.dueAt, recipientProject: r.recipientProject ?? null, via: r.via ?? null, deliveredAt: r.deliveredAt ?? null, readAt: r.readAt ?? null, held: r.held ?? null })
      }
      const stored = oneRow(this.t.db.prepare<[string], MailSql>(`SELECT * FROM mail WHERE id = ?`).get(mail.id))
      return { ...this.t.toMail(stored), duplicate: false }
    })
  }

  /** A message's sender changed, its rows left as they are: a task across a link handed over on the hub, under its one id on both sides (#1948 step 6) */
  repoint(id: string, sender: string, senderProject: string | null, facts: MailFacts): void {
    this.t.db.prepare(`UPDATE mail SET sender = ?, sender_project = ?, facts = ? WHERE id = ?`).run(sender, senderProject, JSON.stringify(facts), id)
  }

  /**
   * Whether a new message `id` answering `replyTo` would close a loop: `replyTo` is `id` itself, or its chain reaches
   * `id` (a message from another machine stored before the one it answers, §14). Walks only when something stored
   * answers `id`; `UNION` ends the walk on a loop already stored
   */
  private answersItself(id: string, replyTo: string): boolean {
    if (replyTo === id) return true
    if (!this.t.db.prepare(`SELECT 1 FROM mail WHERE reply_to = ?`).get(id)) return false
    return !!this.t.db
      .prepare(
        `WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT m.reply_to FROM mail m JOIN up ON m.id = up.id WHERE m.reply_to IS NOT NULL)
         SELECT 1 FROM up WHERE id = ?`,
      )
      .get(replyTo, id)
  }

  message(id: string): MailRow | undefined {
    return this.t.message(id)
  }

  recipients(messageId: string): RecipientRow[] {
    return this.t.rows(`r.message_id = ? ORDER BY r.recipient`, messageId)
  }

  recipient(messageId: string, address: string): RecipientRow | undefined {
    return this.t.rows(`r.message_id = ? AND r.recipient = ?`, messageId, address)[0]
  }

  /**
   * Messages to or from `address`, newest first, `limit` of them, before the message `before` when given (none when it
   * is not stored). The two sides are a `UNION` of two index reads (`mail_sender`, `mail_recipients_by`), not a scan
   */
  feedOf(address: string, opts: { before?: string; limit: number }): MailRow[] {
    return this.t.page(`m.id IN (SELECT id FROM mail WHERE sender = @key UNION SELECT message_id FROM mail_recipients WHERE recipient = @key)`, address, opts)
  }

  /** A reply chain whole, first to last: every message under root `rootId` (`mail_root`) */
  chainOf(rootId: string): MailRow[] {
    return this.t.messages(`m.root_id = @rootId ORDER BY m.created_at, m.id`, { rootId })
  }

  /** The replies to message `id`, oldest first */
  repliesTo(id: string): MailRow[] {
    return this.t.messages(`m.reply_to = @id ORDER BY m.created_at, m.id`, { id })
  }

  /**
   * Mail `mail find` lists, newest first, at most `limit` when given: of `party` (sent or received) when given, else of anyone; never mail
   * `hidden` sent or received (the Assistant's, to a session that may not read it).
   * `since`: sent then or later. `unansweredBy`: a reply it needs from that party, not given and not handled. `unansweredFrom`:
   * sent by that party and still waiting for a reply
   */
  search(q: { party?: string; hidden?: string; since?: number; unansweredBy?: string; unansweredFrom?: string; limit?: number }): MailRow[] {
    const where = ['1 = 1']
    // SQLite reads a negative limit as none
    const args: Record<string, unknown> = { limit: q.limit ?? -1 }
    if (q.party !== undefined) {
      where.push(`(m.sender = @party OR EXISTS (SELECT 1 FROM mail_recipients p WHERE p.message_id = m.id AND p.recipient = @party))`)
      args.party = q.party
    }
    if (q.hidden !== undefined) {
      where.push(`m.sender <> @hidden AND NOT EXISTS (SELECT 1 FROM mail_recipients h WHERE h.message_id = m.id AND h.recipient = @hidden)`)
      args.hidden = q.hidden
    }
    if (q.since !== undefined) {
      where.push('m.created_at >= @since')
      args.since = q.since
    }
    const open = `${WATCHED} AND ${owedRow('u')}`
    if (q.unansweredBy !== undefined) {
      where.push(`EXISTS (SELECT 1 FROM mail_recipients u WHERE u.message_id = m.id AND u.recipient = @by AND ${open})`)
      args.by = q.unansweredBy
    }
    if (q.unansweredFrom !== undefined) {
      where.push(`m.sender = @from AND EXISTS (SELECT 1 FROM mail_recipients u WHERE u.message_id = m.id AND ${open})`)
      args.from = q.unansweredFrom
    }
    return this.t.messages(`${where.join(' AND ')} ORDER BY m.created_at DESC, m.id DESC LIMIT @limit`, args)
  }

  /** The oldest message of `origin` to `recipient`, settled or not: the start_agent task a hub's session started a session here with names that session */
  firstOf(recipient: string, origin: string): MailRow | undefined {
    return this.t.messages(
      `m.id IN (SELECT message_id FROM mail_recipients WHERE recipient = ?) AND m.origin = ? ORDER BY m.created_at, m.id LIMIT 1`,
      recipient,
      origin,
    )[0]
  }

  /** Why mail an app sent was handled without a reply (design §7, §12): the app reads it as the mail's state, as it takes no notice */
  handledWhy(messageId: string, why: HandledWhy): void {
    this.t.db.prepare(`UPDATE mail SET facts = json_set(CASE WHEN json_valid(facts) THEN facts ELSE '{}' END, '$.handled', json(?)) WHERE id = ?`).run(JSON.stringify(why), messageId)
  }

  /** Rows that have served (the refused records of a project that was trusted or dismissed, §7.4): deleted, and each message left with no row */
  deleteRows(rows: readonly RowKey[]): number {
    return this.t.transaction(() => {
      let n = 0
      for (const r of rows) n += this.t.dropRecipients([r.messageId], r.recipient)
      this.t.dropOrphans(rows.map((r) => r.messageId))
      return n
    })
  }

  /** The trash was emptied of `address`: its rows go, and each message left with no row but the person's own. Returns the rows deleted */
  purgeParty(address: string): number {
    return this.t.transaction(() => {
      const ids = this.t.db.prepare<[string], { id: string }>(`SELECT message_id AS id FROM mail_recipients WHERE recipient = ?`).all(address).map((r) => r.id)
      const n = this.t.db.prepare(`DELETE FROM mail_recipients WHERE recipient = ?`).run(address).changes
      // The person's own words stay in their window, sent to nobody kept (§12)
      this.t.dropOrphans(ids, { keepPerson: true })
      return n
    })
  }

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
    const pick = this.t.db.prepare<{ waiting: number; settled: number; notice: number; batch: number }, { id: string }>(
      `SELECT m.id FROM mail m
        WHERE m.created_at <= @waiting
           OR (m.created_at <= @settled AND NOT ${waits})
           OR (m.kind = 'notice' AND m.created_at <= @notice AND NOT ${waits} AND NOT ${unread})
        ORDER BY m.created_at LIMIT @batch`,
    )
    let messages = 0
    for (;;) {
      const n = this.t.transaction(() => {
        const ids = pick.all({ waiting: now - l.waitingMs, settled: now - l.settledMs, notice: now - l.readNoticeMs, batch: l.batch }).map((r) => r.id)
        this.t.dropRecipients(ids, null)
        return this.t.db.prepare(`DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?))`).run(idList(ids)).changes
      })
      messages += n
      if (n === 0) break
    }
    return { messages }
  }
}
