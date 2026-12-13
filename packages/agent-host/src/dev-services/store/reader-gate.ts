import type Database from 'better-sqlite3'
import { type MigrationStep } from './migrations/context.js'
import { pragmaNumber } from './rows.js'
import { readStoreKey, writeStoreKey } from './store-keys.js'

const MIN_READER_KEY = 'min_reader_version'

export class StoreTooNewError extends Error {
  constructor(
    readonly minReaderVersion: number,
    readonly knownVersion: number,
    readonly dbPath: string,
    message = storeTooNewMessage(minReaderVersion, knownVersion, dbPath),
  ) {
    super(message)
    this.name = 'StoreTooNewError'
  }
}

export function storeTooNewMessage(minReaderVersion: number, knownVersion: number, dbPath: string): string {
  return (
    `[agent-host] This data was written by a newer Centralu.\n` +
    `  It can be read from store version ${minReaderVersion} on; this Centralu knows store versions up to ${knownVersion}.\n` +
    `  Update Centralu to open it. Nothing in the data was changed.\n` +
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

  protected refuseIfTooNew(): void {
    const refusal = this.tooNew(this.dbPath)
    if (!refusal) return
    this.db.close()
    throw refusal
  }

  protected tooNew(dbPath: string): StoreTooNewError | null {
    const known = this.latestKnownVersion
    const floor = this.storedMinReader()
    if (floor !== null) return floor > known ? new StoreTooNewError(floor, known, dbPath) : null
    const stored = this.unreadableMinReader()
    const userVersion = pragmaNumber(this.db, 'user_version')
    if (stored === null || userVersion <= known) return null
    return new StoreTooNewError(userVersion, known, dbPath, unreadableFloorMessage(stored, userVersion, known, dbPath))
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
