/**
 * Per field written shown-first: what the host holds as far as the window knows (`held`, and `restore`, which shows it),
 * what this window last showed, and the writes still out
 */
type Slot = { held: unknown; restore: () => void; shown: unknown; out: number; sent: number; heldAt: number }
const slots = new Map<string, Slot>()

/** One field of the store as `shownFirst` reads and writes it; `key` names it once (`session:<id>:name`, `prefs:<key>`) */
export type Field<V> = { key: string; read: () => V; write: (v: V) => void }

/**
 * Shows `value` at once and writes it to the host after (#2786): the screen follows the click, not the round trip. When the
 * last write to the field ends, a screen still showing what this window wrote, which the host does not hold, goes back to
 * what it holds: a refused write is undone, and of two refused in a row neither stays. A change from elsewhere since (the
 * host's event, another window) is left alone. Rejects as `ask` does
 */
export async function shownFirst<V>(field: Field<V>, value: V, ask: () => Promise<unknown>): Promise<void> {
  let slot = slots.get(field.key)
  if (!slot) {
    const before = field.read()
    slot = { held: before, restore: () => field.write(before), shown: value, out: 0, sent: 0, heldAt: 0 }
    slots.set(field.key, slot)
  }
  const n = ++slot.sent
  slot.out++
  try {
    slot.shown = value
    field.write(value)
    await ask()
    // The host applies writes in the order sent: an answer to an earlier one landing late does not move `held` back
    if (n > slot.heldAt) {
      slot.held = value
      slot.heldAt = n
      slot.restore = () => field.write(value)
    }
  } finally {
    if (--slot.out === 0) {
      slots.delete(field.key)
      const now = field.read()
      if (Object.is(now, slot.shown) && !Object.is(now, slot.held)) slot.restore()
    }
  }
}
