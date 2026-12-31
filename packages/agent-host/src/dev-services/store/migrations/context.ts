import type Database from 'better-sqlite3'
import type { VacuumDone } from '../vacuum.js'
import { tableExists } from '../store-keys.js'

export { APP_SETTINGS_DDL } from '../store-keys.js'

export interface MigrationStep {
  to: number
  breaksOlderReaders: boolean
  minReader?: number
  heavy?: true
  run: () => void | 'later'
}

export interface MigrationHost {
  getDb(): Database.Database
  freeDisk(): number | null
  vacuumAfterStep(report?: (done: VacuumDone) => void): void
}

export abstract class MigrationRange {
  constructor(private readonly host: MigrationHost) {}

  protected get db(): Database.Database {
    return this.host.getDb()
  }

  protected freeDisk(): number | null {
    return this.host.freeDisk()
  }

  protected vacuumAfterStep(report?: (done: VacuumDone) => void): void {
    this.host.vacuumAfterStep(report)
  }

  protected addColumn(table: string, column: string, type: string): void {
    if (this.hasTable(table) && !this.hasColumn(table, column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  protected hasColumn(table: string, column: string): boolean {
    return this.db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(table, column) !== undefined
  }

  protected hasTable(name: string): boolean {
    return tableExists(this.db, name)
  }

  abstract steps(): MigrationStep[]
}
