import type Database from 'better-sqlite3'

export const SLICE = 250

export const turnForOthers = () => new Promise<void>((resolve) => setImmediate(resolve))

export async function inSlices(step: () => boolean): Promise<void> {
  while (!step()) await turnForOthers()
}

const BEFORE_FIRST = { seq: Number.MIN_SAFE_INTEGER, rowid: Number.MIN_SAFE_INTEGER, trashed_at: Number.MIN_SAFE_INTEGER, parent_call_id: '' }

type OrderKey = keyof typeof BEFORE_FIRST
type OrderedRow<K extends OrderKey> = { rowid: number; bytes: number } & { [P in K]: (typeof BEFORE_FIRST)[P] }

export type RowsOfOne<K extends OrderKey> = { table: string; where: string; order: readonly K[] }
export type SizedRows = { rows: number; bytes: number }

export async function sizeInSlices<K extends OrderKey>(
  db: Database.Database,
  { table, where, order }: RowsOfOne<K>,
  id: string,
  slice = SLICE,
  each: (rows: OrderedRow<K>[]) => void = () => {},
): Promise<SizedRows> {
  const keys = order.join(', ')
  const pick = db.prepare<unknown[], OrderedRow<K>>(
    `SELECT ${[...new Set(['rowid', ...order])].join(', ')}, octet_length(payload) as bytes FROM ${table}
      WHERE ${where} AND (${keys}) > (${order.map(() => '?').join(', ')}) ORDER BY ${keys} LIMIT ?`,
  )
  const size = { rows: 0, bytes: 0 }
  let after: (string | number)[] = order.map((k) => BEFORE_FIRST[k])
  await inSlices(() => {
    const rows = pick.all(id, ...after, slice)
    each(rows)
    for (const row of rows) {
      size.rows++
      size.bytes += row.bytes
    }
    const last = rows.at(-1)
    if (last) after = order.map((k) => last[k])
    return rows.length < slice
  })
  return size
}
