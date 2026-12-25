import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV88 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 88,
        breaksOlderReaders: false,
        heavy: true,
        run: () => {
          this.db.exec(`CREATE INDEX IF NOT EXISTS messages_markers ON messages(session_id, seq) WHERE kind = 'marker'`)
        },
      },
    ]
  }
}
