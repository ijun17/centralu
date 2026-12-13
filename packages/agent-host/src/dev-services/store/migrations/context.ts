import type Database from 'better-sqlite3'
import type { VacuumDone } from '../vacuum.js'
import { tableExists } from '../store-keys.js'

export { APP_SETTINGS_DDL } from '../store-keys.js'

export interface MigrationStep {
  to: number
  breaksOlderReaders: boolean
  minReader?: number
  heavy?: true
  ownTransaction?: true
  run: () => void
}

export interface MigrationHost {
  getDb(): Database.Database
  vacuumAfterStep(report?: (done: VacuumDone) => void): void
}

export abstract class MigrationRange {
  constructor(private readonly host: MigrationHost) {}

  protected get db(): Database.Database {
    return this.host.getDb()
  }

  protected vacuumAfterStep(report?: (done: VacuumDone) => void): void {
    this.host.vacuumAfterStep(report)
  }

  protected addColumn(table: string, column: string, type: string): void {
    const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(${table})`).all()
    if (cols.length > 0 && !cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  protected hasTable(name: string): boolean {
    return tableExists(this.db, name)
  }

  abstract steps(): MigrationStep[]
}
