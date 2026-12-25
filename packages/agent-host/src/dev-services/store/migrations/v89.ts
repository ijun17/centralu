import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV89 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 89,
        breaksOlderReaders: false,
        run: () => {
          this.addColumn('mail_recipients', 'note', 'INTEGER')
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS mail_recipients_owing ON mail_recipients(recipient) WHERE settled IS NULL AND note IS NOT 1;
            CREATE INDEX IF NOT EXISTS mail_created ON mail(created_at);
            CREATE INDEX IF NOT EXISTS mail_notices ON mail(created_at) WHERE kind = 'notice';
          `)
        },
      },
    ]
  }
}
