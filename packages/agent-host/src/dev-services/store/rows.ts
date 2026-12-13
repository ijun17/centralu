import type Database from 'better-sqlite3'

export function oneRow<T>(row: T | undefined): T {
  if (row === undefined) throw new Error('A query that always answers a row answered none')
  return row
}

export function pragmaNumber(db: Database.Database, name: string): number {
  const v: unknown = db.pragma(name, { simple: true })
  if (typeof v !== 'number') throw new Error(`PRAGMA ${name} answered ${typeof v}, not a number`)
  return v
}

