import type Database from 'better-sqlite3'

/*
 * The mail words earlier builds wrote and this one does not (#2633, owner 12-06: mail has two kinds), and the one mapping of each to
 * this build's: store step 83 rewrites them once, `rewriteOldMailWords` again at each open for rows a rolled-back build wrote after the
 * step, and the readers (`toMail`, `toRecipient`, a receipt merged from another computer) read them so in between. A word no build
 * of this list wrote still reads as the reader's default.
 */

/** A kind an earlier build wrote: a task is a message that needs a reply, a report a message that needs none (its `reply_to` kept) */
export const OLD_KINDS = { task: { kind: 'message', needsReply: true }, report: { kind: 'message', needsReply: false } } as const

/**
 * A settled word an earlier build wrote whose meaning does not depend on its row: `reported` is `answered`, as a reply answers a message;
 * `gone` is `done`, as this build settles what waited on an archived session. `legacy` (store step 75's move) depends on its row, so only
 * `rewriteOldMailWords` maps it: open where a held answer is on it, or it is the person's and its message needed their reply as written (a
 * task to the person never stood in their Waiting); else `done`
 */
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

/**
 * Rewrites every row in an earlier build's words into this build's, by the mapping above, and drops `facts.legacyKind`. The `legacy` rows go
 * first, read against `needs_reply` as written, before a task's is raised. Returns how many rows changed
 */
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
