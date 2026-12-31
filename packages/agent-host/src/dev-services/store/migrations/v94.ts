import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV94 extends MigrationRange {
  steps(): MigrationStep[] {
    return [{ to: 94, breaksOlderReaders: false, run: () => {} }]
  }
}
