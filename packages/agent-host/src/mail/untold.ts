import { z } from 'zod'
import { MailMoveParams, MailRowState } from '@cc/protocol'

const ROWS_MAX = 500

const Untold = z.union([z.object({ computer: z.string(), row: MailRowState }), z.object({ computer: z.string(), move: MailMoveParams })])
export type Untold = z.infer<typeof Untold>

export type UntoldList = { read(): Untold[]; write(items: readonly Untold[]): void }
export type ListSettings = { list<T extends object>(key: string, has: (x: object) => boolean): { read(): T[]; write(items: readonly T[]): void } }

export function untoldList(settings: ListSettings): UntoldList {
  return settings.list<Untold>('mail.onwardRows', (x) => Untold.safeParse(x).success)
}

export function nextUntold(list: UntoldList, computer: string, most: number): Untold[] {
  const waits = list.read().filter((w) => w.computer === computer)
  const move = waits.find((w) => 'move' in w)
  return move ? [move] : waits.slice(0, most)
}

export function keepUntold(list: UntoldList, computer: string, rows: readonly MailRowState[]): number {
  const before = list.read()
  const newest = new Map<string, Untold>()
  const others = before.filter((w) => w.computer !== computer || 'move' in w)
  for (const w of [...before, ...rows.map((row) => ({ computer, row }))]) {
    if (w.computer !== computer || !('row' in w)) continue
    const key = `${w.row.messageId}|${w.row.recipient}|${w.row.sender ?? ''}`
    newest.delete(key)
    newest.set(key, w)
  }
  const after = [...others, ...[...newest.values()].slice(-ROWS_MAX)]
  if (JSON.stringify(after) !== JSON.stringify(before)) list.write(after)
  return Math.max(0, newest.size - ROWS_MAX)
}

export function dropUntold(list: UntoldList, told: readonly Untold[]): void {
  const done = new Set(told.map((w) => JSON.stringify(w)))
  list.write(list.read().filter((w) => !done.delete(JSON.stringify(w))))
}
