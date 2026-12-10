/**
 * Step 82 (#2633, design §8 and §11): what the person's Mark done or Drop of a chain left moves once onto its mails. The build of v81 is
 * this build's `Store` with step 82 left out.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { Store } from './store.js'
import type { NewMail } from './store/mailbox.js'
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
  const m: NewMail = {
    id, sender: o.sender, senderProject: null, kind: 'message', body: id, needsReply: o.needsReply, replyTo: o.replyTo ?? null, causeId: null, depth: 0,
    urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: o.at,
  }
  return s.mailbox.messages.insert(m, [{ recipient: o.to, dueAt: o.at }]).id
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
    // Sent after the close, or in a chain the person never closed: as it was
    expect(row(later, PERSON)).toMatchObject({ settled: null, readAt: null })
    expect(row(open_, PERSON)).toMatchObject({ settled: null, readAt: null })
  })
})
