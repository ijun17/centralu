import type Database from 'better-sqlite3'
import { type MigrationStep } from './migrations/context.js'
import { OLDEST_STORE } from './migrations/v27.js'
import { pragmaNumber } from './rows.js'
import { readStoreKey, writeStoreKey } from './store-keys.js'

const MIN_READER_KEY = 'min_reader_version'

export class StoreRefusedError extends Error {}

export function storeTooNewMessage(minReaderVersion: number, knownVersion: number, dbPath: string): string {
  return (
    `[agent-host] This data was written by a newer Centralu.\n` +
    `  It can be read from store version ${minReaderVersion} on; this Centralu knows store versions up to ${knownVersion}.\n` +
    `  Update Centralu to open it. Nothing in the data was changed.\n` +
    `  Store: ${dbPath}`
  )
}

function storeTooOldMessage(version: number, dbPath: string): string {
  return (
    `[agent-host] This data was written by a Centralu too old for this one to open.\n` +
    `  In a terminal, run: npx centralu@0.1.0-beta.45 serve\n` +
    `  When it says "listening", stop it with Ctrl+C and start this Centralu again.\n` +
    `  Nothing in the data was changed.\n` +
    `  It is at store version ${version}; this Centralu opens store versions from ${OLDEST_STORE} on.\n` +
    `  Store: ${dbPath}`
  )
}

function unreadableFloorMessage(stored: string, userVersion: number, knownVersion: number, dbPath: string): string {
  return (
    `[agent-host] This data was written by a newer Centralu, and which versions can read it cannot be told.
` +
    `  app_settings.${MIN_READER_KEY} holds ${JSON.stringify(stored.slice(0, 40))}, not a store version; the store is at version ${userVersion}, and this Centralu knows store versions up to ${knownVersion}.
` +
    `  Update Centralu to open it. Nothing in the data was changed.
` +
    `  Store: ${dbPath}`
  )
}

export abstract class ReaderGate {
  protected abstract db: Database.Database
  protected abstract readonly dbPath: string
  protected abstract migrationSteps(): MigrationStep[]

  get latestKnownVersion(): number {
    const steps = this.migrationSteps()
    return steps.at(-1)?.to ?? 0
  }

  get minReaderVersion(): number {
    return this.storedMinReader() ?? 0
  }

  protected get isNew(): boolean {
    return this.db.prepare(`SELECT 1 FROM sqlite_master`).get() === undefined
  }

  protected refuseIfUnreadable(): void {
    const refusal = this.tooNew() ?? this.tooOld()
    if (refusal !== null) throw new StoreRefusedError(refusal)
  }

  private tooNew(): string | null {
    const known = this.latestKnownVersion
    const floor = this.storedMinReader()
    if (floor !== null) return floor > known ? storeTooNewMessage(floor, known, this.dbPath) : null
    const stored = this.unreadableMinReader()
    const userVersion = pragmaNumber(this.db, 'user_version')
    return stored === null || userVersion <= known ? null : unreadableFloorMessage(stored, userVersion, known, this.dbPath)
  }

  private tooOld(): string | null {
    const version = pragmaNumber(this.db, 'user_version')
    return version < OLDEST_STORE && !this.isNew ? storeTooOldMessage(version, this.dbPath) : null
  }

  protected storedMinReader(): number | null {
    const raw = readStoreKey(this.db, MIN_READER_KEY)
    return raw !== null ? floorOf(raw) : null
  }

  protected unreadableMinReader(): string | null {
    const raw = readStoreKey(this.db, MIN_READER_KEY)
    return raw !== null && floorOf(raw) === null ? raw : null
  }

  protected writeMinReader(version: number): void {
    writeStoreKey(this.db, MIN_READER_KEY, String(version))
  }
}

function floorOf(raw: string): number | null {
  const n = Number(raw)
  return raw.trim() !== '' && Number.isInteger(n) && n >= 0 ? n : null
}
