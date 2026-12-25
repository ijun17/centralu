import { HELD, ROLE_VIA, WAITING, WATCHED, idList, owedRow, type MailSql, type MailTable } from './mail-table.js'
import { MAILBOX_RETENTION, MailConflict, MailTargetMissing, type MailRow, type MailboxSweepLimits, type NewMail, type NewRecipient, type RecipientRow, type RowKey, type StoredMail } from './mail-shapes.js'
import type { HandledWhy, MailFacts } from './mail-facts.js'
import { oneRow } from './rows.js'

export class MailMessages {
  private removing = false

  constructor(private readonly t: MailTable, private readonly removed: () => void) {}

  readonly roleVia = ROLE_VIA

  isTargetMissing(e: unknown): e is MailTargetMissing {
    return e instanceof MailTargetMissing
  }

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
        `INSERT INTO mail_recipients (message_id, recipient, recipient_project, via, due_at, delivered_at, read_at, held, note)
         VALUES (@messageId, @recipient, @recipientProject, @via, @dueAt, @deliveredAt, @readAt, @held, @note)`,
      )
      for (const r of recipients) {
        row.run({ messageId: mail.id, recipient: r.recipient, dueAt: r.dueAt, recipientProject: r.recipientProject ?? null, via: r.via ?? null, deliveredAt: r.deliveredAt ?? null, readAt: r.readAt ?? null, held: r.held ?? null, note: mail.needsReply ? null : 1 })
      }
      const stored = oneRow(this.t.db.prepare<[string], MailSql>(`SELECT * FROM mail WHERE id = ?`).get(mail.id))
      return { ...this.t.toMail(stored), duplicate: false }
    })
  }

  repoint(id: string, sender: string, senderProject: string | null, facts: MailFacts): void {
    this.t.db.prepare(`UPDATE mail SET sender = ?, sender_project = ?, facts = ? WHERE id = ?`).run(sender, senderProject, JSON.stringify(facts), id)
  }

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

  feedOf(address: string, opts: { before?: string; limit: number }): MailRow[] {
    return this.t.page(`m.id IN (SELECT id FROM mail WHERE sender = @key UNION SELECT message_id FROM mail_recipients WHERE recipient = @key)`, address, opts)
  }

  sentTexts(sender: string, containing: string): string[] {
    return this.t.db.prepare<[string, string], { body: string }>(`SELECT body FROM mail WHERE sender = ? AND instr(body, ?) > 0`).all(sender, containing).map((r) => r.body)
  }

  chainOf(rootId: string): MailRow[] {
    return this.t.messages(`m.root_id = @rootId ORDER BY m.created_at, m.id`, { rootId })
  }

  chainRowsOf(rootId: string, address: string): RecipientRow[] {
    return this.t.rows(`m.root_id = ? AND r.recipient = ?`, rootId, address)
  }

  repliesTo(id: string): MailRow[] {
    return this.t.messages(`m.reply_to = @id ORDER BY m.created_at, m.id`, { id })
  }

  search(q: { party?: string; hidden?: string; since?: number; unansweredBy?: string; unansweredFrom?: string; limit?: number }): MailRow[] {
    const where = ['1 = 1']
    const args: Record<string, unknown> = { limit: q.limit ?? -1 }
    if (q.party !== undefined) {
      where.push(`m.id IN (SELECT id FROM mail WHERE sender = @party UNION SELECT message_id FROM mail_recipients WHERE recipient = @party)`)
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
    if (q.unansweredBy !== undefined) {
      where.push(`${WATCHED} AND m.id IN (SELECT u.message_id FROM mail_recipients u WHERE u.recipient = @by AND ${owedRow('u')})`)
      args.by = q.unansweredBy
    }
    if (q.unansweredFrom !== undefined) {
      where.push(`m.sender = @from AND ${WATCHED} AND EXISTS (SELECT 1 FROM mail_recipients u WHERE u.message_id = m.id AND ${owedRow('u')})`)
      args.from = q.unansweredFrom
    }
    return this.t.messages(`${where.join(' AND ')} ORDER BY m.created_at DESC, m.id DESC LIMIT @limit`, args)
  }

  firstOf(recipient: string, origin: string): MailRow | undefined {
    return this.t.messages(
      `m.id IN (SELECT message_id FROM mail_recipients WHERE recipient = ?) AND m.origin = ? ORDER BY m.created_at, m.id LIMIT 1`,
      recipient,
      origin,
    )[0]
  }

  handledWhy(messageId: string, why: HandledWhy): void {
    this.t.db.prepare(`UPDATE mail SET facts = json_set(CASE WHEN json_valid(facts) THEN facts ELSE '{}' END, '$.handled', json(?)) WHERE id = ?`).run(JSON.stringify(why), messageId)
  }

  deleteRows(rows: readonly RowKey[]): number {
    return this.t.transaction(() => {
      let n = 0
      for (const r of rows) n += this.t.dropRecipients([r.messageId], r.recipient)
      this.t.dropOrphans(rows.map((r) => r.messageId))
      return n
    })
  }

  purgeParty(address: string): number {
    const rows = this.t.transaction(() => {
      const ids = this.t.db.prepare<[string], { id: string }>(`SELECT message_id AS id FROM mail_recipients WHERE recipient = ?`).all(address).map((r) => r.id)
      const n = this.t.db.prepare(`DELETE FROM mail_recipients WHERE recipient = ?`).run(address).changes
      this.t.dropOrphans(ids, { keepPerson: true })
      return n
    })
    if (rows > 0) this.removed()
    return rows
  }

  async sweep(now: number, limits: Partial<MailboxSweepLimits> = {}): Promise<{ messages: number }> {
    if (this.removing) return { messages: 0 }
    this.removing = true
    let messages = 0
    try {
      while (this.t.db.open) {
        const n = this.dropOld(now, { ...MAILBOX_RETENTION, ...limits })
        if (n === 0) break
        messages += n
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      return { messages }
    } finally {
      this.removing = false
      if (messages > 0 && this.t.db.open) this.removed()
    }
  }

  private dropOld(now: number, l: MailboxSweepLimits): number {
    const waits = `EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND (
        (r.settled IS NULL AND r.released_at IS NULL AND ${WATCHED})
        OR (r.delivered_at IS NULL AND ${WAITING})
        OR (${HELD})))`
    const unread = `EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id = m.id AND r.read_at IS NULL)`
    const pick = (until: number, done: string, only = '') =>
      this.t.db
        .prepare<[number, number, number], { id: string }>(
          `SELECT m.id FROM mail m WHERE m.created_at <= ? ${only} AND (m.created_at <= ? OR (${done})) LIMIT ?`,
        )
        .all(until, now - l.waitingMs, l.batch)
        .map((r) => r.id)
    return this.t.transaction(() => {
      const settled = pick(now - l.settledMs, `NOT ${waits}`)
      const ids = settled.length > 0 ? settled : pick(now - l.readNoticeMs, `NOT ${waits} AND NOT ${unread}`, `AND m.kind = 'notice'`)
      this.t.dropRecipients(ids, null)
      return this.t.db.prepare(`DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?))`).run(idList(ids)).changes
    })
  }
}
