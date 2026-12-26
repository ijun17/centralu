import { describe, expect, it } from 'vitest'
import { close, open, storeFile, type Build } from './store-mirrored-names.test-helpers.js'
import { plansOf } from './stored-rows.test-helpers.js'

const [A, B, C] = ['session:h1/a', 'session:h1/b', 'session:h1/c']

function writtenAt88(s: Build, id: string, recipient: string, ask: boolean): void {
  s.raw.prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, created_at) VALUES (?, '${A}', 'message', ?, ?, 'hello', 1)`).run(id, ask ? 1 : 0, id)
  s.raw.prepare(`INSERT INTO mail_recipients (message_id, recipient, due_at, delivered_at) VALUES (?, ?, 1, 2)`).run(id, recipient)
}

function written(s: Build, id: string, recipient: string, needsReply: boolean): void {
  s.mailbox.messages.insert(
    { id, sender: A, senderProject: null, kind: 'message', needsReply, replyTo: null, causeId: null, depth: 0, urgent: false, body: 'hello', facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: 1 },
    [{ recipient, dueAt: 1, deliveredAt: 2 }],
  )
}

const indexed = (s: Build) =>
  s.raw.prepare<[], { id: string }>(`SELECT message_id AS id FROM mail_recipients INDEXED BY mail_recipients_owing WHERE settled IS NULL AND note IS NOT 1 ORDER BY 1`).all().map((r) => r.id)

describe('store step 89: who owes an answer is found without a look at every note', () => {
  it('a note is never in the index, and an ask only until it is settled', () => {
    const s = open(89)
    for (let i = 0; i < 5; i++) written(s, `note${i}`, B, false)
    written(s, 'open', B, true)
    written(s, 'settled', C, true)
    s.mailbox.replies.settle('settled', C, 'done', 3)
    expect(indexed(s)).toEqual(['open'])
    expect(s.mailbox.replies.awaitingRecipients()).toEqual([B])
    expect(s.mailbox.replies.awaitingAnswer(B).map((r) => r.messageId)).toEqual(['open'])
    const plan = plansOf(s, () => s.mailbox.replies.awaitingRecipients())
    expect(plan).toContainEqual(expect.stringContaining('INDEX mail_recipients_owing'))
  })

  it('a build at step 88 on this store still looks only at what is not settled', () => {
    const s = open(89)
    const plan = s.raw
      .prepare<[], { detail: string }>(
        `EXPLAIN QUERY PLAN SELECT DISTINCT r.recipient FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.recipient LIKE 'session:%' AND m.kind = 'message' AND m.needs_reply = 1 AND r.settled IS NULL`,
      )
      .all()
    expect(plan[0]?.detail).toBe('SCAN r USING INDEX mail_recipients_open')
  })

  it('an ask from before the step is still owed after it, and so is one a build at step 88 writes later', () => {
    const file = storeFile()
    const before = open(88, file)
    writtenAt88(before, 'first', B, true)
    writtenAt88(before, 'note', C, false)
    close(before)

    const s = open(89, file)
    expect(s.migrationsRun).toBe(1)
    expect(s.mailbox.replies.awaitingRecipients()).toEqual([B])
    close(s)

    const back = open(88, file)
    expect([back.migrationsRun, back.schemaVersion]).toEqual([0, 89])
    writtenAt88(back, 'later', C, true)
    close(back)

    const again = open(89, file)
    expect(again.migrationsRun).toBe(0)
    expect(again.mailbox.replies.awaitingRecipients().sort()).toEqual([B, C])
    expect(again.mailbox.replies.awaitingAnswer(C).map((r) => r.messageId)).toEqual(['later'])
  })
})
