import type Database from 'better-sqlite3'

// The mail words earlier builds wrote, and the one mapping to this build's (#2633): store step 83, each open after it, and the readers use it

/** A task is a message that needs a reply, a report one that needs none, its `reply_to` kept */
export const OLD_KINDS = { task: { kind: 'message', needsReply: true }, report: { kind: 'message', needsReply: false } } as const

/** A settled word whose meaning does not depend on its row. `legacy` does, so only the rewrite maps it (docs/agent-host/store-migrations.md, step 83) */
export const OLD_SETTLED = { reported: 'answered', gone: 'done' } as const

/** The store step that first rewrote these words: a store below it is an earlier build's, left as it is */
export const OLD_MAIL_WORDS_STEP = 83

const oldWord = <T extends object>(table: T, word: string): word is Extract<keyof T, string> => Object.hasOwn(table, word)

/** A stored kind as this build reads it: an earlier build's word as `OLD_KINDS` maps it, else undefined */
export function oldKind(word: string): (typeof OLD_KINDS)[keyof typeof OLD_KINDS] | undefined {
  return oldWord(OLD_KINDS, word) ? OLD_KINDS[word] : undefined
}

/** A stored settled word as this build reads it, `legacy` left to the rewrite: an earlier build's word as `OLD_SETTLED` maps it, else undefined */
export function oldSettled(word: string): (typeof OLD_SETTLED)[keyof typeof OLD_SETTLED] | undefined {
  return oldWord(OLD_SETTLED, word) ? OLD_SETTLED[word] : undefined
}

/** Rewrites every row in an earlier build's words. `legacy` goes first, read against `needs_reply` as written, before a task's is raised */
export function rewriteOldMailWords(db: Database.Database): number {
  let n = 0
  const run = (sql: string, ...args: unknown[]) => (n += db.prepare(sql).run(...args).changes)
  db.transaction(() => {
    run(`UPDATE mail_recipients SET settled = NULL, settled_at = NULL WHERE settled = 'legacy'
          AND (answer_id IS NOT NULL OR (recipient = 'person' AND message_id IN (SELECT id FROM mail WHERE needs_reply = 1)))`)
    run(`UPDATE mail_recipients SET settled = 'done' WHERE settled = 'legacy'`)
    for (const [word, now] of Object.entries(OLD_SETTLED)) run(`UPDATE mail_recipients SET settled = ? WHERE settled = ?`, now, word)
    for (const [word, now] of Object.entries(OLD_KINDS)) run(`UPDATE mail SET kind = ?, needs_reply = ? WHERE kind = ?`, now.kind, now.needsReply ? 1 : 0, word)
    run(`UPDATE mail SET facts = json_remove(facts, '$.legacyKind') WHERE json_valid(facts) AND json_type(facts, '$.legacyKind') IS NOT NULL`)
  })()
  return n
}
