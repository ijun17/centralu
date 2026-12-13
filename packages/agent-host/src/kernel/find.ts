export const WORDS_CHARS = 200

export function givenWords(words: string | readonly string[] | undefined): string[] {
  return (typeof words === 'string' ? [words] : (words ?? [])).map((w) => w.trim()).filter(Boolean)
}

export const wordsTooLong = (words: string | readonly string[] | undefined): boolean => givenWords(words).join('').length > WORDS_CHARS

export function find<T>(words: string | readonly string[] | undefined, items: readonly T[], fields: (item: T) => readonly (string | null | undefined)[]): T[] {
  const wanted = givenWords(words).map((w) => w.toLowerCase())
  if (!wanted.length) return [...items]
  return items
    .map((item, at) => {
      const text = fields(item).filter(Boolean).join('\n').toLowerCase()
      return { item, at, score: wanted.filter((w) => text.includes(w)).length }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map((r) => r.item)
}
