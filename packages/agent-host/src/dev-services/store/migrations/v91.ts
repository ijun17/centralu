import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV91 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 91,
        breaksOlderReaders: true,
        minReader: 90,
        run: () => {
          if (this.hasColumn('sessions', 'last_read_seq')) this.db.exec(`ALTER TABLE sessions DROP COLUMN last_read_seq`)
        },
      },
      {
        to: 92,
        breaksOlderReaders: false,
        run: () => {},
      },
    ]
  }
}
