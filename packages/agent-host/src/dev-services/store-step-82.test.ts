import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

let newest = 82

class Build extends Store {
  protected override migrationSteps(): MigrationStep[] {
    return super.migrationSteps().filter((s) => s.to <= newest)
  }

  get raw(): Database.Database {
    return this.db
  }

  upgrade(to: number): void {
    newest = to
    try {
      this.migrate()
    } finally {
      newest = 82
    }
  }
}

function open(version: number): Build {
  newest = version
  try {
    return new Build()
  } finally {
    newest = 82
  }
}

const stores: Build[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
})

const A = 'session:h1/a'
const PERSON = 'person'
const CLOSED_AT = 300

function mail(s: Build, id: string, o: { sender: string; to: string; needsReply: boolean; at: number; replyTo?: string }): string {
  s.raw
    .prepare(`INSERT INTO mail (id, sender, kind, needs_reply, reply_to, root_id, body, facts, created_at) VALUES (?, ?, 'message', ?, ?, ?, ?, '{}', ?)`)
    .run(id, o.sender, o.needsReply ? 1 : 0, o.replyTo ?? null, o.replyTo ?? id, id, o.at)
  s.raw.prepare(`INSERT INTO mail_recipients (message_id, recipient, due_at) VALUES (?, ?, ?)`).run(id, o.to, o.at)
  return id
}

describe('store step 82', () => {
  it('in a chain the person closed, each mail sent by the close is read by them and its mark comes off as the close took it; the rest stays', () => {
    const s = open(81)
    stores.push(s)
    const root = mail(s, 'h1.m_root', { sender: A, to: PERSON, needsReply: true, at: 100 })
    const note = mail(s, 'h1.m_note', { sender: A, to: PERSON, needsReply: false, at: 150, replyTo: root })
    const answered = mail(s, 'h1.m_answered', { sender: A, to: PERSON, needsReply: true, at: 160, replyTo: root })
    s.mailbox.replies.settle(answered, PERSON, 'answered', 170, 'h1.m_x')
    const asked = mail(s, 'h1.m_asked', { sender: PERSON, to: A, needsReply: true, at: 200, replyTo: root })
    const later = mail(s, 'h1.m_later', { sender: A, to: PERSON, needsReply: true, at: 400, replyTo: root })
    const open_ = mail(s, 'h1.m_open', { sender: A, to: PERSON, needsReply: true, at: 100 })
    s.raw.prepare(`UPDATE mail SET facts = json_set(facts, '$.closed', json(?)) WHERE id = ?`).run(JSON.stringify({ outcome: 'finished', at: CLOSED_AT }), root)

    s.upgrade(82)
    const row = (id: string, to: string) => s.mailbox.messages.recipient(id, to)
    expect(row(root, PERSON)).toMatchObject({ settled: 'done', settledAt: CLOSED_AT, readAt: CLOSED_AT })
    expect(row(note, PERSON)).toMatchObject({ settled: null, readAt: CLOSED_AT })
    expect(row(answered, PERSON)).toMatchObject({ settled: 'answered', settledAt: 170, readAt: CLOSED_AT })
    expect(row(asked, A)).toMatchObject({ settled: 'withdrawn', settledAt: CLOSED_AT })
    expect(row(later, PERSON)).toMatchObject({ settled: null, readAt: null })
    expect(row(open_, PERSON)).toMatchObject({ settled: null, readAt: null })
  })
})
