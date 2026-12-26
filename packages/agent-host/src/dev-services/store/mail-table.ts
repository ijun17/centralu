import type Database from 'better-sqlite3'
import { z } from 'zod'
import { MailChoices } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'
import { MailFacts, RELEASE_WHY } from './mail-facts.js'
import { MAIL_KINDS, SETTLED, type MailRow, type PendingRow, type RecipientRow } from './mail-shapes.js'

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

export const likePrefix = (prefix: string) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

export const pastPrefix = (prefix: string) => `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`

export const WATCHED = `m.needs_reply = 1`
export const owedRow = (alias?: string) => {
  const at = alias ? `${alias}.` : ''
  return `${at}settled IS NULL AND ${at}answer_id IS NULL`
}
export const WAITING = `r.read_at IS NULL AND (r.held IS NULL OR r.held = 'released') AND r.released_at IS NULL`
export const HELD = `r.held IS NOT NULL AND r.held NOT IN ('released', 'dismissed')`
export const AWAITING = `m.kind = 'message' AND m.needs_reply = 1 AND r.delivered_at IS NOT NULL AND r.settled IS NULL AND r.note IS NOT 1 AND r.released_at IS NULL
  AND r.answer_id IS NULL AND (r.held IS NULL OR r.held = 'released')`
export const isReminder = (n: string) => `(${n}.sender = 'centralu' AND ${n}.kind = 'notice' AND json_valid(${n}.facts) AND json_type(${n}.facts, '$.reminder') IS NOT NULL)`
export const ROLE_VIA = 'assistant'
export const isRoleVia = (via: unknown): boolean => via === ROLE_VIA

const RECIPIENT_HOLD_WORDS = ['uncertain', 'failed', 'loop', 'policy'] as const
export const RECIPIENT_HOLDS = `(${RECIPIENT_HOLD_WORDS.map((w) => `'${w}'`).join(', ')})`

export const LINK_HOLD = 'link' as const

export const linkHoldEnds = (after: string): string => `held = CASE WHEN held = '${LINK_HOLD}' AND ${after} IS NOT NULL THEN NULL ELSE held END`

export const HIDDEN_HOLDS = ['policy', 'loop'] as const
export const HIDDEN_SQL = HIDDEN_HOLDS.map((w) => `'${w}'`).join(', ')

export const idList = (ids: readonly string[]): string => JSON.stringify(ids)

export class MailTable {
  private factsWarned = false

  constructor(readonly db: Database.Database) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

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

  private readFacts(id: string, raw: string): MailFacts {
    const value = parseJson(raw)
    const facts = factsFrom(value)
    if (!this.factsWarned && (!isObj(value) || Object.keys(facts).length < Object.keys(value).length)) {
      this.factsWarned = true
      console.warn(`[mail] the facts of message ${id} do not read whole; what does not read is left out: ${raw.slice(0, 120)}`)
    }
    return facts
  }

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

  withMessages(rows: readonly RecipientRow[]): PendingRow[] {
    return rows.flatMap((row) => {
      const message = this.message(row.messageId)
      return message ? [{ row, message }] : []
    })
  }

  page(where: string, key: string, opts: { before?: string; limit: number }): MailRow[] {
    const anchor = opts.before === undefined ? undefined : this.message(opts.before)
    if (opts.before !== undefined && !anchor) return []
    return this.messages(
      `${where} AND (@at IS NULL OR m.created_at < @at OR (m.created_at = @at AND m.id < @id)) ORDER BY m.created_at DESC, m.id DESC LIMIT @limit`,
      { key, at: anchor?.createdAt ?? null, id: anchor?.id ?? '', limit: opts.limit },
    )
  }

  update(set: string, setArgs: readonly (string | number | null)[], recipient: string, ids: readonly string[], also?: string): number {
    return this.db
      .prepare(`UPDATE mail_recipients SET ${set} WHERE recipient = ?${also ? ` AND ${also}` : ''} AND message_id IN (SELECT value FROM json_each(?))`)
      .run(...setArgs, recipient, JSON.stringify(ids)).changes
  }

  dropRecipients(ids: readonly string[], recipient: string | null): number {
    return this.db.prepare(`DELETE FROM mail_recipients WHERE message_id IN (SELECT value FROM json_each(?)) AND recipient = COALESCE(?, recipient)`).run(idList(ids), recipient).changes
  }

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

function choicesFrom(raw: string | null): MailChoices | null {
  if (raw === null) return null
  const parsed = MailChoices.safeParse(parseJson(raw))
  return parsed.success ? parsed.data : null
}
