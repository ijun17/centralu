import type Database from 'better-sqlite3'

export const OLD_KINDS = { task: { kind: 'message', needsReply: true }, report: { kind: 'message', needsReply: false } } as const

export const OLD_SETTLED = { reported: 'answered', gone: 'done' } as const

export const OLD_MAIL_WORDS_STEP = 83

const oldWord = <T extends object>(table: T, word: string): word is Extract<keyof T, string> => Object.hasOwn(table, word)

export function oldSettled(word: string): (typeof OLD_SETTLED)[keyof typeof OLD_SETTLED] | undefined {
  return oldWord(OLD_SETTLED, word) ? OLD_SETTLED[word] : undefined
}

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
