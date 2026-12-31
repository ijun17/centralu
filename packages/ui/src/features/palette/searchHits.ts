export type FoundHits<T> = { query: string; list: T[]; unreached?: { name: string }[] }

export const NO_HITS: FoundHits<never> = { query: '', list: [] }

export function hitsAnswer(found: FoundHits<unknown>, typed: string): boolean {
  return found.query === typed.trim()
}

export function enterMayOpen(row: { kind: string }, fresh: boolean): boolean {
  return row.kind !== 'message' || fresh
}
