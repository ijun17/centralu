/** The longest a find's words may be, all its strings together (owner 12-05 Q5): no count of strings and no cap per string */
export const WORDS_CHARS = 200

/** Words as a find takes them: a string is one string, a list each of its items; blanks are dropped */
export function wordsOf(words: string | readonly string[] | undefined): string[] {
  return (typeof words === 'string' ? [words] : (words ?? [])).map((w) => w.trim()).filter(Boolean)
}

/** Whether words are longer, all together, than a find takes */
export const wordsTooLong = (words: string | readonly string[] | undefined): boolean => wordsOf(words).join('').length > WORDS_CHARS

/**
 * The one search every tool's `find` runs (sessions, mail, apps, commands; design §4④): each string is matched whole, as written, so a
 * particular sentence can be found exactly (owner 12-05 Q5). An item matches when any string is in any of its fields, and the more
 * strings it matches the higher it ranks; synonyms come as a list. No words: every item, in its order.
 */
export function find<T>(words: string | readonly string[] | undefined, items: readonly T[], fields: (item: T) => readonly (string | null | undefined)[], limit = 20): T[] {
  const wanted = wordsOf(words).map((w) => w.toLowerCase())
  if (!wanted.length) return items.slice(0, limit)
  return items
    .map((item, at) => {
      const text = fields(item).filter(Boolean).join('\n').toLowerCase()
      return { item, at, score: wanted.filter((w) => text.includes(w)).length }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, limit)
    .map((r) => r.item)
}
