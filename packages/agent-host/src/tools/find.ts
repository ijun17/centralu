/**
 * The one search every tool's `find` runs (sessions, apps, commands): the words are split, an item matches when any word
 * is in any of its fields, and the more words it matches the higher it ranks. Models give several words, synonyms
 * included, so one that misses costs nothing. No words: every item, in its order.
 */
export function find<T>(words: string | undefined, items: readonly T[], fields: (item: T) => readonly (string | null | undefined)[], limit = 20): T[] {
  const wanted = (words ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean)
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
