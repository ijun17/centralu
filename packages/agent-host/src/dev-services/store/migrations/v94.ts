import { MigrationRange, type MigrationStep } from './context.js'
import { MIRRORED_TABLES } from './v86.js'

export class StepsV94 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 94,
        breaksOlderReaders: false,
        run: () => {
          for (const name of MIRRORED_TABLES) this.leaveOldTable(`app_${name}`, `miniapp_${name}`)
        },
      },
    ]
  }

  private leaveOldTable(old: string, now: string): void {
    for (const write of ['added', 'changed', 'removed']) this.db.exec(`DROP TRIGGER IF EXISTS ${old}_${write}; DROP TRIGGER IF EXISTS ${now}_${write}`)
    const keys = this.db.prepare<unknown[], { name: string }>(`SELECT name FROM pragma_table_info(?) WHERE pk > 0`).all(now).map((c) => c.name).join(', ')
    this.db.exec(`DELETE FROM ${old} WHERE (${keys}) IN (SELECT ${keys} FROM ${now})`)
  }
}
