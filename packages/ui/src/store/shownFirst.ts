type Slot = { held: unknown; restore: () => void; shown: unknown; out: number; sent: number; heldAt: number }
const slots = new Map<string, Slot>()

export type Field<V> = { key: string; read: () => V; write: (v: V) => void }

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
