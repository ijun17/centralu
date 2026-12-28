import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV90 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 90,
        breaksOlderReaders: false,
        run: () => {
          if (!this.hasColumn('sessions', 'last_read_seq')) return
          this.db.exec(`
            UPDATE sessions SET interruption = json_set(interruption, '$.seen', json('true'))
            WHERE json_valid(interruption) AND state NOT IN ('working', 'waiting_approval')
              AND last_read_seq >= (SELECT MAX(seq) FROM messages WHERE session_id = sessions.id);
            UPDATE sessions SET last_read_seq = 0;
          `)
        },
      },
    ]
  }
}
