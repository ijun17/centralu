import { MigrationRange, type MigrationStep } from './context.js'

export const HANDED_OFF_FROM = `CASE WHEN json_valid(payload) AND json_extract(payload, '$.type') = 'handoff' THEN json_extract(payload, '$.fromSessionId') END`

export class StepsV93 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 93,
        breaksOlderReaders: false,
        heavy: true,
        run: () => {
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS messages_by_person ON messages(session_id, ts) WHERE role = 'user' AND kind = 'text';
            CREATE INDEX IF NOT EXISTS messages_handoffs ON messages(${HANDED_OFF_FROM}) WHERE kind = 'marker' AND ${HANDED_OFF_FROM} IS NOT NULL;
          `)
        },
      },
    ]
  }
}
