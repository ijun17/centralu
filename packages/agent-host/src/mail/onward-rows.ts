import { z } from 'zod'
import { MailRowState } from '@cc/protocol'

const ONWARD_MAX = 500

const OnwardRow = z.object({ computer: z.string(), row: MailRowState })
export type OnwardRow = z.infer<typeof OnwardRow>

export type OnwardStore = { read(): OnwardRow[]; write(rows: readonly OnwardRow[]): void }
export type ListSettings = { list<T extends object>(key: string, has: (x: object) => boolean): { read(): T[]; write(items: readonly T[]): void } }

export function onwardStore(settings: ListSettings | undefined): OnwardStore | undefined {
  return settings?.list<OnwardRow>('mail.onwardRows', (x) => OnwardRow.safeParse(x).success)
}

export function waitingFor(store: OnwardStore | undefined, computer: string, most: number): OnwardRow[] {
  return (store?.read() ?? []).filter((w) => w.computer === computer).slice(0, most)
}

export function keepOnward(store: OnwardStore | undefined, computer: string, rows: readonly MailRowState[], linked: (computer: string) => boolean): number {
  const before = store?.read() ?? []
  const newest = new Map<string, OnwardRow>()
  const all = [...before, ...rows.map((row) => ({ computer, row }))].filter((w) => linked(w.computer))
  for (const w of all.filter((a) => a.computer === computer)) {
    const key = `${w.row.messageId}|${w.row.recipient}|${w.row.sender ?? ''}`
    newest.delete(key)
    newest.set(key, w)
  }
  const after = [...all.filter((a) => a.computer !== computer), ...[...newest.values()].slice(-ONWARD_MAX)]
  if (JSON.stringify(after) !== JSON.stringify(before)) store?.write(after)
  return Math.max(0, newest.size - ONWARD_MAX)
}

export function passedOnward(store: OnwardStore | undefined, passed: readonly OnwardRow[]): void {
  const done = new Set(passed.map((w) => JSON.stringify(w)))
  store?.write(store.read().filter((w) => !done.has(JSON.stringify(w))))
}
