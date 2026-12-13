import { randomBytes } from 'node:crypto'
import type Database from 'better-sqlite3'
import { sessionAddress } from '../../../kernel/address.js'
import { messageIdOf, UlidMaker } from '../../../kernel/ids.js'
import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV65 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 65,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mail (
              id             TEXT PRIMARY KEY,
              sender         TEXT NOT NULL,
              sender_project TEXT,
              kind           TEXT NOT NULL,
              needs_reply    INTEGER NOT NULL DEFAULT 0,
              reply_to       TEXT,
              root_id        TEXT NOT NULL,
              cause_id       TEXT,
              depth          INTEGER NOT NULL DEFAULT 0,
              urgent         INTEGER NOT NULL DEFAULT 0,
              body           TEXT NOT NULL,
              facts          TEXT NOT NULL DEFAULT '{}',
              dedupe_key     TEXT,
              origin         TEXT,
              legacy_thread  TEXT,
              created_at     INTEGER NOT NULL,
              UNIQUE (sender, dedupe_key)
            );
            CREATE INDEX IF NOT EXISTS mail_root   ON mail(root_id, created_at);
            CREATE INDEX IF NOT EXISTS mail_reply  ON mail(reply_to) WHERE reply_to IS NOT NULL;
            CREATE INDEX IF NOT EXISTS mail_cause  ON mail(cause_id) WHERE cause_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS mail_sender ON mail(sender, created_at);
            CREATE INDEX IF NOT EXISTS mail_legacy ON mail(legacy_thread) WHERE legacy_thread IS NOT NULL;
            CREATE TABLE IF NOT EXISTS mail_recipients (
              message_id        TEXT NOT NULL,
              recipient         TEXT NOT NULL,
              recipient_project TEXT,
              via               TEXT,
              due_at            INTEGER NOT NULL,
              attempt_at        INTEGER,
              delivered_at      INTEGER,
              read_at           INTEGER,
              held              TEXT,
              attempts          INTEGER NOT NULL DEFAULT 0,
              last_error        TEXT,
              turn_seq          INTEGER,
              settled           TEXT,
              settled_at        INTEGER,
              answer_id         TEXT,
              reminded          INTEGER NOT NULL DEFAULT 0,
              reminded_at       INTEGER,
              released_at       INTEGER,
              released_why      TEXT,
              told_at           INTEGER,
              PRIMARY KEY (message_id, recipient)
            );
            CREATE INDEX IF NOT EXISTS mail_recipients_by      ON mail_recipients(recipient, delivered_at);
            CREATE INDEX IF NOT EXISTS mail_recipients_pending ON mail_recipients(recipient, due_at) WHERE delivered_at IS NULL;
            CREATE INDEX IF NOT EXISTS mail_recipients_open    ON mail_recipients(recipient) WHERE settled IS NULL;
            CREATE INDEX IF NOT EXISTS mail_recipients_untold  ON mail_recipients(released_at) WHERE released_at IS NOT NULL AND told_at IS NULL;
          `)
          this.addColumn('mail_turns', 'message_id', 'TEXT')
          this.addColumn('mail_turns', 'starter_id', 'TEXT')
          this.addColumn('mail_turns', 'ended_how', 'TEXT')
          this.addColumn('sessions', 'mail_args', 'INTEGER')
        },
      },
      {
        to: 66,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`CREATE INDEX IF NOT EXISTS mail_recipients_held ON mail_recipients(held) WHERE held IS NOT NULL`)
        },
      },
      {
        to: 67,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`CREATE TABLE IF NOT EXISTS mail_numbers (n INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL UNIQUE)`)
        },
      },
      {
        to: 68,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (cols.length === 0) return
          this.addColumn('sessions', 'is_assistant', 'INTEGER NOT NULL DEFAULT 0')
          if (cols.some((c) => c.name === 'is_orchestrator')) this.db.exec(`UPDATE sessions SET is_assistant = is_orchestrator`)
        },
      },
      {
        to: 69,
        breaksOlderReaders: true,
        minReader: 68,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (cols.some((c) => c.name === 'is_orchestrator') && cols.some((c) => c.name === 'is_assistant')) {
            this.db.exec(`UPDATE sessions SET is_assistant = is_orchestrator`)
          }
          if (!this.hasTable('app_settings')) return
          const copy = this.db.prepare(
            `INSERT INTO app_settings (key, value) SELECT ?, value FROM app_settings WHERE key = ?
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          const drop = this.db.prepare(`DELETE FROM app_settings WHERE key = ? AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = ?)`)
          for (const [old, renamed] of [
            ['orchestrator_tool', 'assistant_tool'],
            ['orchestrator_mcp_proposals', 'assistant_mcp_proposals'],
            ['orchestrator_skill_proposals', 'assistant_skill_proposals'],
            ['orchestrator_skills', 'assistant_skills'],
          ] as const) {
            copy.run(renamed, old)
            drop.run(renamed, old)
          }
        },
      },
      {
        to: 70,
        breaksOlderReaders: false,
        run: () => {
          this.addColumn('mail', 'choices', 'TEXT')
        },
      },
      {
        to: 71,
        breaksOlderReaders: false,
        run: () => {
          this.addColumn('mail', 'subject', 'TEXT')
        },
      },
      {
        to: 72,
        breaksOlderReaders: false,
        run: () => {
          if (!this.hasTable('mail_recipients')) return
          if (this.db.prepare(`SELECT 1 FROM mail_recipients WHERE held IN ('budget', 'policy') LIMIT 1`).get() === undefined) return
          endOldHolds(this.db)
        },
      },
      {
        to: 73,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mail_watches (
              id          TEXT PRIMARY KEY,
              owner       TEXT NOT NULL,
              source      TEXT NOT NULL,
              target      TEXT NOT NULL,
              spec        TEXT NOT NULL,
              note        TEXT NOT NULL DEFAULT '',
              state       TEXT NOT NULL,
              last_key    TEXT,
              fired_count INTEGER NOT NULL DEFAULT 0,
              created_at  INTEGER NOT NULL,
              expires_at  INTEGER NOT NULL,
              next_at     INTEGER,
              ended_at    INTEGER,
              ended_by    TEXT
            );
            CREATE INDEX IF NOT EXISTS mail_watches_owner ON mail_watches(owner, state);
            CREATE INDEX IF NOT EXISTS mail_watches_due ON mail_watches(state, next_at);
          `)
        },
      },
      {
        to: 74,
        breaksOlderReaders: true,
        minReader: 70,
        run: () => this.oneRecordOfOwedWork(),
      },
    ]
  }

  private oneRecordOfOwedWork(): void {
    if (this.hasTable('app_settings')) this.db.prepare(`DELETE FROM app_settings WHERE substr(key, 1, instr(key, ':') - 1) IN (SELECT value FROM json_each(?))`).run(JSON.stringify(RETIRED_SESSION_KEYS))
    if (this.hasTable('delegated_turns')) this.db.exec(`DELETE FROM delegated_turns`)
    if (!this.hasTable('mail') || !this.hasTable('mail_recipients') || !this.hasTable('sessions')) return
    const queued = this.hasTable('queued_requests')
      ? this.db.prepare<[], { session: string; caller: string; via: string; text: string }>(`SELECT session_id AS session, caller_session_id AS caller, via, text FROM queued_requests ORDER BY queued_at, rowid`).all()
      : []
    const marks = this.hasTable('report_marks') ? this.db.prepare<[], { session: string; caller: string }>(`SELECT session_id AS session, caller_session_id AS caller FROM report_marks ORDER BY marked_at`).all() : []
    const tasks = new OldWorkTasks(this.db, () => this.hostId())
    for (const q of queued) if (OLD_SEND_ORIGINS.includes(q.via) && q.text.trim() !== '') tasks.write(q.caller, q.session, { body: q.text, origin: () => q.via, delivered: false })
    for (const m of marks) {
      tasks.write(m.caller, m.session, { body: ADOPTED_TASK, origin: (session) => (session.askedBy === m.caller ? 'start_agent' : 'send_to_session'), delivered: true })
    }
    if (queued.length > 0) this.db.exec(`DELETE FROM queued_requests`)
    if (marks.length > 0) this.db.exec(`DELETE FROM report_marks`)
  }

  private hostId(): string {
    const stored = this.db.prepare<[string], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(HOST_ID_KEY)?.value
    if (stored && /^hub-[0-9a-f]{8}$/.test(stored)) return stored
    const made = `hub-${randomBytes(4).toString('hex')}`
    this.db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(HOST_ID_KEY, made)
    return made
  }
}

const HOST_ID_KEY = 'hub.selfId'

const TASK_LIMIT = 16_000
const REQUEST_CUT = '\n[Centralu: cut here. The request was longer; the rest was not kept.]'

function cutTask(text: string): string {
  const task = text.trim()
  return task.length > TASK_LIMIT ? task.slice(0, TASK_LIMIT - REQUEST_CUT.length) + REQUEST_CUT : task
}

const OLD_SEND_ORIGINS = ['agent_session', 'ask_project', 'send_to_session']

const RETIRED_SESSION_KEYS = ['turn_inputs', 'report_turn', 'input_origins', 'report_paused', 'person_report_paused']

const ADOPTED_TASK = 'Work given before this version of Centralu wrote it down as mail. The conversation of the session that does it shows what was asked.'

type KeptSession = { project: string | null; askedBy: string | null }

class OldWorkTasks {
  private readonly ulids = new UlidMaker()
  private readonly now = Date.now()
  private host: string | null = null
  private readonly kept: Database.Statement<[string], KeptSession>
  private readonly open: Database.Statement<[string, string], unknown>
  private readonly mail: Database.Statement
  private readonly row: Database.Statement

  constructor(db: Database.Database, private readonly hostId: () => string) {
    this.kept = db.prepare(`SELECT project_id AS project, asked_by_session_id AS askedBy FROM sessions WHERE id = ? AND deleted_at IS NULL`)
    this.open = db.prepare(`SELECT 1 FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE m.sender = ? AND m.kind = 'task' AND r.recipient = ? AND r.settled IS NULL`)
    this.mail = db.prepare(
      `INSERT INTO mail (id, sender, sender_project, kind, needs_reply, reply_to, root_id, cause_id, depth, urgent, body, facts, origin, created_at)
       VALUES (@id, @sender, @senderProject, 'task', 0, NULL, @id, NULL, 0, 0, @body, '{}', @origin, @now)`,
    )
    this.row = db.prepare(`INSERT INTO mail_recipients (message_id, recipient, recipient_project, due_at, delivered_at, read_at) VALUES (@id, @recipient, @project, @dueAt, @delivered, @delivered)`)
  }

  write(callerId: string, sessionId: string, t: { body: string; origin: (session: KeptSession) => string; delivered: boolean }): void {
    const caller = this.kept.get(callerId)
    const session = this.kept.get(sessionId)
    if (!caller || !session || callerId === sessionId) return
    this.host ??= this.hostId()
    const pair = addresses(this.host, callerId, sessionId)
    if (!pair) return
    const [sender, recipient] = pair
    if (t.delivered && this.open.get(sender, recipient) !== undefined) return
    const id = messageIdOf(this.host, this.ulids.next(this.now))
    this.mail.run({ id, sender, senderProject: caller.project, body: cutTask(t.body), origin: t.origin(session), now: this.now })
    this.row.run({ id, recipient, project: session.project, dueAt: t.delivered ? this.now : this.now + 2_000, delivered: t.delivered ? this.now : null })
  }
}

export function endOldHolds(db: Database.Database, moved?: readonly number[]): void {
  db.prepare(
    `UPDATE mail_recipients SET held = 'dismissed', attempt_at = NULL, last_error = NULL, attempts = 0
      WHERE held = 'budget'
         OR (held = 'policy'
             AND CASE WHEN @moved IS NULL THEN settled = 'legacy' ELSE rowid IN (SELECT value FROM json_each(@moved)) END
             AND NOT EXISTS (
               SELECT 1 FROM mail m, sessions s
                WHERE m.id = mail_recipients.message_id AND m.kind = 'message' AND s.deleted_at IS NULL
                  AND m.sender_project IS NOT NULL
                  AND COALESCE((SELECT p.trusted FROM projects p WHERE p.id = m.sender_project), 0) = 0
                  AND mail_recipients.recipient LIKE 'session:%' AND substr(mail_recipients.recipient, instr(mail_recipients.recipient, '/') + 1) = s.id
                  AND s.project_id IS NOT m.sender_project))`,
  ).run({ moved: moved ? JSON.stringify(moved) : null })
}

function addresses(host: string, callerId: string, sessionId: string): [string, string] | null {
  try {
    return [sessionAddress(host, callerId), sessionAddress(host, sessionId)]
  } catch {
    return null
  }
}
