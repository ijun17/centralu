import { parseAddress } from '../../../kernel/address.js'
import { MigrationRange, type MigrationStep } from './context.js'
import { endOldHolds } from './v65.js'

export class StepsV75 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 75,
        breaksOlderReaders: true,
        minReader: 74,
        run: () => this.moveThreadMail(),
      },
      {
        to: 76,
        breaksOlderReaders: true,
        minReader: 75,
        run: () => {
          for (const table of ['mail_blockers', 'mail_participants', 'mail_receipts', 'mail_messages', 'mail_threads', 'report_marks', 'delegated_turns', 'queued_requests']) {
            this.db.exec(`DROP TABLE IF EXISTS ${table}`)
          }
          this.db.exec(`DROP INDEX IF EXISTS mail_turns_open`)
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (cols.some((c) => c.name === 'mail_args')) this.db.exec(`ALTER TABLE sessions DROP COLUMN mail_args`)
        },
      },
      {
        to: 77,
        breaksOlderReaders: false,
        run: () => this.addColumn('mail_recipients', 'given_again_at', 'INTEGER'),
      },
      {
        to: 78,
        breaksOlderReaders: true,
        minReader: 75,
        run: () => {
          this.db.exec(`DROP TABLE IF EXISTS grid_panels`)
          this.db.exec(`DELETE FROM approval_rules WHERE substr(matcher, -1) = '*'`)
        },
      },
      {
        to: 79,
        breaksOlderReaders: false,
        run: () => {
          if (this.hasTable('app_settings')) {
            this.db.exec(`DELETE FROM app_settings WHERE key IN ('orchestrator_tool', 'orchestrator_mcp_proposals', 'orchestrator_skill_proposals', 'orchestrator_skills')`)
          }
          if (this.hasTable('mail_recipients')) this.db.exec(`UPDATE mail_recipients SET via = 'assistant' WHERE via = 'orchestrator'`)
        },
      },
    ]
  }

  private moveThreadMail(): void {
    if (!['mail_threads', 'mail_messages', 'mail_receipts', 'mail', 'mail_recipients', 'sessions', 'projects'].every((t) => this.hasTable(t))) return
    const now = Date.now()
    const pending = this.pendingReceipts(now)
    if (pending.length === 0) return
    const rootOf = this.db.prepare<[string], { root_id: string }>(`SELECT root_id FROM mail WHERE id = ?`)
    const insertMail = this.db.prepare(
      `INSERT OR IGNORE INTO mail (id, sender, sender_project, kind, needs_reply, reply_to, root_id, urgent, body, facts, origin, legacy_thread, created_at)
       VALUES (@id, @sender, @senderProject, @kind, @needsReply, @replyTo, @rootId, @urgent, @body, @facts, @origin, @legacyThread, @createdAt)`,
    )
    const insertRow = this.db.prepare(
      `INSERT OR IGNORE INTO mail_recipients (message_id, recipient, via, due_at, attempt_at, delivered_at, read_at, held, attempts, last_error, settled, settled_at)
       VALUES (@messageId, @recipient, @via, @dueAt, @attemptAt, @deliveredAt, @readAt, @held, @attempts, @lastError, @settled, @now)`,
    )
    const handled = this.db.prepare(
      `UPDATE mail_receipts SET handled_at = @now, delivered_at = COALESCE(delivered_at, @now), read_at = COALESCE(read_at, @now) WHERE message_id = @id AND recipient = @recipient`,
    )
    const sessionRow = this.db.prepare<[string], { project: string | null; assistant: number; trashed: number }>(
      `SELECT project_id AS project, is_assistant = 1 AND (project_id IS NULL OR deleted_at IS NOT NULL) AS assistant, deleted_at IS NOT NULL AS trashed FROM sessions WHERE id = ?`,
    )
    const sessionOf = (address: string) => {
      const party = parseAddress(address)
      return party?.kind === 'session' ? sessionRow.get(party.sessionId) : undefined
    }
    const releasedTo = new Map<string, string[]>()
    for (const p of pending) if (p.held === 'released') releasedTo.set(p.id, [...(releasedTo.get(p.id) ?? []), p.recipient])
    const moved: number[] = []
    for (const p of pending) {
      const sender = parseAddress(p.sender)
      const from = sessionOf(p.sender)
      const senderProject = sender?.kind === 'session' ? ((from?.trashed === 0 ? from.project : null) ?? (p.sender === p.t_owner ? p.t_project_id : null)) : null
      const target = p.reply_to === null ? undefined : rootOf.get(p.reply_to)
      const kind = movedKind(p.kind, p.t_origin)
      const facts = {
        ...movedFacts(p.facts),
        legacyKind: p.kind,
        ...(quiet(sender?.kind ?? 'session', p) ? { quiet: true } : {}),
        ...(p.needs_owner === 1 ? { needsOwner: true } : {}),
        ...(releasedTo.has(p.id) ? { releasedTo: releasedTo.get(p.id) } : {}),
      }
      insertMail.run({
        id: p.id,
        sender: p.sender,
        senderProject,
        kind,
        needsReply: p.kind === 'question' ? 1 : 0,
        replyTo: target ? p.reply_to : null,
        rootId: target?.root_id ?? p.id,
        urgent: p.urgent === 1 ? 1 : 0,
        body: p.body,
        facts: JSON.stringify(facts),
        origin: p.seq === 1 ? p.t_origin : 'mail',
        legacyThread: p.thread_id,
        createdAt: p.created_at,
      })
      const to = sessionOf(p.recipient)
      const row = insertRow.run({
        messageId: p.id,
        recipient: p.recipient,
        via: p.recipient === p.t_assignee && to?.assistant === 1 && p.t_owner !== p.recipient ? 'assistant' : null,
        dueAt: p.due_at,
        attemptAt: p.attempt_at,
        deliveredAt: p.delivered_at,
        readAt: p.read_at,
        held: p.held !== null && CARRIED_HOLDS.includes(p.held) ? p.held : null,
        attempts: p.attempts,
        lastError: p.last_error,
        settled: kind === 'task' && to?.trashed === 1 ? 'gone' : 'legacy',
        now,
      })
      if (row.changes === 1) moved.push(Number(row.lastInsertRowid))
      handled.run({ now, id: p.id, recipient: p.recipient })
    }
    endOldHolds(this.db, moved)
  }

  private pendingReceipts(now: number): PendingReceipt[] {
    return this.db
      .prepare<[number], PendingReceipt>(
        `SELECT m.id, m.thread_id, m.seq, m.sender, m.kind, m.urgent, m.needs_owner, m.wake, m.reply_to, m.body, m.facts, m.created_at,
                r.recipient, r.due_at, r.attempt_at, r.delivered_at, r.read_at, r.held, r.attempts, r.last_error,
                t.project_id AS t_project_id, t.owner AS t_owner, t.assignee AS t_assignee, t.origin AS t_origin
           FROM mail_receipts r JOIN mail_messages m ON m.id = r.message_id JOIN mail_threads t ON t.id = m.thread_id
          WHERE r.handled_at IS NULL AND COALESCE(r.held, '') <> 'dismissed' AND m.created_at >= ?
            AND (r.delivered_at IS NULL OR r.read_at IS NULL OR m.kind = 'question')
          ORDER BY m.thread_id, m.seq, r.recipient`,
      )
      .all(now - MOVE_WITHIN_MS)
  }
}

const MOVE_WITHIN_MS = 180 * 24 * 60 * 60 * 1000

const CARRIED_HOLDS = ['uncertain', 'failed', 'loop', 'policy', 'released', 'budget']

const TASK_ORIGINS = ['person', 'start_agent', 'agent_session', 'send_to_session', 'create_session', 'ask_project']

type PendingReceipt = {
  id: string
  thread_id: string
  seq: number
  sender: string
  kind: string
  urgent: number
  needs_owner: number
  wake: string | null
  reply_to: string | null
  body: string
  facts: string
  created_at: number
  recipient: string
  due_at: number
  attempt_at: number | null
  delivered_at: number | null
  read_at: number | null
  held: string | null
  attempts: number
  last_error: string | null
  t_project_id: string | null
  t_owner: string
  t_assignee: string | null
  t_origin: string
}

function movedKind(kind: string, threadOrigin: string): 'task' | 'message' | 'report' | 'notice' {
  if (kind === 'assign' && TASK_ORIGINS.includes(threadOrigin)) return 'task'
  if (kind === 'report') return 'report'
  return kind === 'notice' || kind === 'event' ? 'notice' : 'message'
}

function movedFacts(raw: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const facts: Record<string, unknown> = { ...value }
  if (Array.isArray(facts.waitingOn)) facts.waitingOn = facts.waitingOn.length
  return facts
}

function quiet(senderKind: string, m: { kind: string; wake: string | null; needs_owner: number }): boolean {
  if (m.kind === 'event') return true
  if (senderKind === 'centralu') return m.wake === 'no'
  if (senderKind !== 'app') return false
  return m.wake === 'no' || (m.kind === 'notice' && m.needs_owner !== 1 && m.wake !== 'yes')
}
