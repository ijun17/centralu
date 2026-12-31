import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV93 extends MigrationRange {
  steps(): MigrationStep[] {
    return [{ to: 93, breaksOlderReaders: false, run: () => {} }]
  }
}
