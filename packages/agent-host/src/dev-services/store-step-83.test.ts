/**
 * Step 83 (#2633, owner 12-06): mail has two kinds, a message and Centralu's notice. Tasks and reports become messages, and the words only
 * earlier builds read (`legacyKind`, settled `reported` and `legacy`) the nearest this build reads. The build of v82 is this build's `Store` with
 * step 83 left out, written to raw, as that build's code wrote kinds and words this one no longer names.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

let newest = 83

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
      newest = 83
    }
  }
}

/** The store as the build whose newest step is `version` opens it: in memory, or the one at `file` */
function open(version: number, file?: string): Build {
  newest = version
  try {
    const s = new Build(file)
    stores.push(s)
    return s
  } finally {
    newest = 83
  }
}

const stores: Build[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) await removeTree(d)
})

const A = 'session:h1/a'
const B = 'session:h1/b'
const PERSON = 'person'

/** A message as a build of v82 wrote it: any kind and facts, one row with the given settled word and answer */
function written(s: Build, id: string, m: { kind: string; sender?: string; to?: string; needsReply?: boolean; replyTo?: string; facts?: object; settled?: string | null; answerId?: string }): string {
  s.raw
    .prepare(`INSERT INTO mail (id, sender, kind, needs_reply, reply_to, root_id, body, facts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100)`)
    .run(id, m.sender ?? A, m.kind, m.needsReply ? 1 : 0, m.replyTo ?? null, m.replyTo ?? id, id, JSON.stringify(m.facts ?? {}))
  s.raw
    .prepare(`INSERT INTO mail_recipients (message_id, recipient, due_at, delivered_at, settled, settled_at, answer_id) VALUES (?, ?, 100, 100, ?, ?, ?)`)
    .run(id, m.to ?? B, m.settled ?? null, m.settled ? 150 : null, m.answerId ?? null)
  return id
}

/** The v82 store every case starts from: a task, its report, and rows settled in the words only earlier builds write */
function v82(file?: string) {
  const s = open(82, file)
  const ids = {
    task: written(s, 'h1.m_task', { kind: 'task', facts: { legacyKind: 'assign', handedOver: true } }),
    report: written(s, 'h1.m_report', { kind: 'report', sender: 'centralu', to: A, replyTo: 'h1.m_task', facts: { legacyKind: 'report', quiet: true } }),
    reported: written(s, 'h1.m_reported', { kind: 'task', settled: 'reported' }),
    heldAnswer: written(s, 'h1.m_held', { kind: 'message', needsReply: true, settled: 'legacy', answerId: 'h1.m_answer' }),
    personOwed: written(s, 'h1.m_person', { kind: 'message', needsReply: true, to: PERSON, settled: 'legacy' }),
    personNote: written(s, 'h1.m_personNote', { kind: 'message', to: PERSON, settled: 'legacy' }),
    // A task to the person, its needs-reply mark down as an earlier build wrote a task's: never in their Waiting (review L11)
    personTask: written(s, 'h1.m_personTask', { kind: 'task', to: PERSON, settled: 'legacy' }),
    sessionOwed: written(s, 'h1.m_session', { kind: 'message', needsReply: true, settled: 'legacy' }),
    gone: written(s, 'h1.m_gone', { kind: 'task', settled: 'gone' }),
    answered: written(s, 'h1.m_answered', { kind: 'message', needsReply: true, settled: 'answered', answerId: 'h1.m_a2' }),
  }
  return { s, ids }
}

const raw = (s: Build, id: string) =>
  s.raw.prepare<[string], { kind: string; needs_reply: number; reply_to: string | null; facts: string }>(`SELECT kind, needs_reply, reply_to, facts FROM mail WHERE id = ?`).get(id)
const settled = (s: Build, id: string) =>
  s.raw.prepare<[string], { settled: string | null; settled_at: number | null; answer_id: string | null }>(`SELECT settled, settled_at, answer_id FROM mail_recipients WHERE message_id = ?`).get(id)

describe('store step 83', () => {
  it('makes a task a message that needs a reply and a report a reply that needs none, and drops the word a thread message had', () => {
    const { s, ids } = v82()
    s.upgrade(83)
    expect(raw(s, ids.task)).toEqual({ kind: 'message', needs_reply: 1, reply_to: null, facts: JSON.stringify({ handedOver: true }) })
    expect(raw(s, ids.report)).toEqual({ kind: 'message', needs_reply: 0, reply_to: ids.task, facts: JSON.stringify({ quiet: true }) })
    expect(s.mailbox.message(ids.task)).toMatchObject({ kind: 'message', needsReply: true, facts: { handedOver: true } })
    // Still watched: the task's open row waits for its reply as a message's does
    expect(s.mailbox.watchedFrom(A).map((r) => r.messageId)).toContain(ids.task)
  })

  it('settles a reported row as answered and a gone one done, opens a legacy row a held answer is on or the person still owes, and makes any other legacy row done', () => {
    const { s, ids } = v82()
    s.upgrade(83)
    expect(settled(s, ids.reported)).toEqual({ settled: 'answered', settled_at: 150, answer_id: null })
    expect(settled(s, ids.heldAnswer)).toEqual({ settled: null, settled_at: null, answer_id: 'h1.m_answer' })
    expect(settled(s, ids.personOwed)).toEqual({ settled: null, settled_at: null, answer_id: null })
    expect(settled(s, ids.personNote)).toEqual({ settled: 'done', settled_at: 150, answer_id: null })
    expect(settled(s, ids.personTask)).toEqual({ settled: 'done', settled_at: 150, answer_id: null })
    expect(settled(s, ids.sessionOwed)).toEqual({ settled: 'done', settled_at: 150, answer_id: null })
    expect(settled(s, ids.gone)).toEqual({ settled: 'done', settled_at: 150, answer_id: null })
    expect(settled(s, ids.answered)).toEqual({ settled: 'answered', settled_at: 150, answer_id: 'h1.m_a2' })
    // The person's question still waits on them; the session's old one is no longer owed
    expect(s.mailbox.search({ unansweredBy: PERSON }).map((m) => m.id)).toEqual([ids.personOwed])
    expect(s.mailbox.search({ unansweredBy: B }).map((m) => m.id)).toEqual([ids.task])
    // A dropped held answer opens its row again, as any held answer's
    expect(s.mailbox.answerDropped('h1.m_answer')).toBe(1)
  })

  it('leaves nothing for a build of v82 to refuse: it opens the store, runs nothing, and reads each row in a kind and word it writes itself', () => {
    const dir = tempRoot('cc-store-83-')
    dirs.push(dir)
    const file = `${dir}/store.db`
    const { s, ids } = v82(file)
    s.upgrade(83)
    s.close()
    stores.pop()
    const back = open(82, file)
    expect([back.migrationsRun, back.schemaVersion]).toEqual([0, 83])
    // What it shows changed in meaning, not in shape: a former task is a question waiting for a reply, its report a plain message answering it
    expect([raw(back, ids.task), raw(back, ids.report)]).toEqual([
      { kind: 'message', needs_reply: 1, reply_to: null, facts: JSON.stringify({ handedOver: true }) },
      { kind: 'message', needs_reply: 0, reply_to: ids.task, facts: JSON.stringify({ quiet: true }) },
    ])
    // The kinds and settled words a build of v82 writes itself (its `MAIL_KINDS` and `SETTLED`): no default stands in for any of them
    expect(back.raw.prepare<[], { kind: string }>(`SELECT DISTINCT kind FROM mail`).all().map((r) => r.kind)).toEqual(['message'])
    expect(new Set(back.raw.prepare<[], { settled: string | null }>(`SELECT settled FROM mail_recipients`).all().map((r) => r.settled))).toEqual(new Set([null, 'answered', 'done']))
  })

  it('reads what a rolled-back build writes after the step as the step maps it, and the next open rewrites it so (review D3)', () => {
    const dir = tempRoot('cc-store-83-back-')
    dirs.push(dir)
    const file = `${dir}/store.db`
    v82(file).s.upgrade(83)
    stores.splice(0).forEach((x) => x.close())
    // The previous build again, after a rollback: it writes its own words, which step 83, already run, never sees
    const back = open(82, file)
    const task = written(back, 'h1.m_late', { kind: 'task' })
    const report = written(back, 'h1.m_lateReport', { kind: 'report', replyTo: 'h1.m_late', settled: 'reported' })
    const gone = written(back, 'h1.m_lateGone', { kind: 'message', needsReply: true, settled: 'gone' })
    // In between, this build's readers read them as the step maps them
    expect(back.mailbox.message(task)).toMatchObject({ kind: 'message', needsReply: true })
    expect(back.mailbox.message(report)).toMatchObject({ kind: 'message', needsReply: false, replyTo: task })
    expect([back.mailbox.recipient(report, B)?.settled, back.mailbox.recipient(gone, B)?.settled]).toEqual(['answered', 'done'])
    back.close()
    stores.pop()
    // And this build's next open rewrites them
    const again = open(83, file)
    expect([raw(again, task)?.kind, raw(again, task)?.needs_reply, raw(again, report)?.kind]).toEqual(['message', 1, 'message'])
    expect([settled(again, report)?.settled, settled(again, gone)?.settled]).toEqual(['answered', 'done'])
  })
})
