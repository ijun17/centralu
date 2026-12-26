export type Unbroken = { end: number; length: number }
type Held = { text: string; unbroken?: Unbroken | undefined }

export function withPiece(held: Held, piece: { text: string; storedTextLength?: number | undefined }): Held {
  const text = held.text + piece.text
  const end = piece.storedTextLength
  if (end === undefined) return { text, unbroken: undefined }
  const start = end - piece.text.length
  const before = held.text.length === start ? start : held.unbroken?.end === start ? held.unbroken.length : 0
  return { text, unbroken: { end, length: before + piece.text.length } }
}

export function withStored(live: Held, stored: string): Held {
  if (!live.unbroken) return { text: live.text.startsWith(stored) ? live.text : stored, unbroken: undefined }
  const { end, length } = live.unbroken
  const lacking = end - stored.length
  return lacking > 0 && lacking <= length ? { text: stored + live.text.slice(-lacking), unbroken: { end, length: end } } : { text: stored, unbroken: undefined }
}
