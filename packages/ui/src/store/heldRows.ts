import type { AppState } from './state.js'
import type { Stretch } from './state/conversation.js'

type Held = readonly Stretch[]

const adjoin = (a: Stretch, b: Stretch): boolean => a.from <= b.to + 1 && b.from <= a.to + 1

export const holdsRow = (held: Held, seq: number): boolean => held.some((h) => h.from <= seq && seq <= h.to)

export const inHole = (held: Held, seq: number): boolean => seq < (held.at(-1)?.from ?? 0) && !holdsRow(held, seq)

export function withStretch(held: Held, added: Stretch): Held {
  if (added.to < added.from) return held
  const met = [added, ...held.filter((h) => adjoin(h, added))]
  const joined = { from: Math.min(...met.map((h) => h.from)), to: Math.max(...met.map((h) => h.to)) }
  return [...held.filter((h) => !adjoin(h, added)), joined].sort((a, b) => a.from - b.from)
}

export function withHeard(all: AppState['held'], sessionId: string, seq: number): AppState['held'] {
  const held = all[sessionId] ?? []
  return seq > (held.at(-1)?.to ?? 0) ? { ...all, [sessionId]: withStretch(held, { from: seq, to: seq }) } : all
}

export const cutBelow = (held: Held, seq: number): Held => held.filter((h) => h.to >= seq).map((h) => ({ ...h, from: Math.max(h.from, seq) }))

export const liesApart = (held: Held, page: Stretch): boolean => page.to < (held.at(-1)?.from ?? 0) && !held.some((h) => adjoin(h, page))
