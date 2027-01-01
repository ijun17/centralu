import Database from 'better-sqlite3'
import { isObj } from '../kernel/json-value.js'
import { pragmaNumber } from './store/rows.js'
import { readFileSync } from 'node:fs'
import { shippedPath } from '../os.js'
import type { Os } from '../os/port.js'
import { realOs } from '../os/real.js'
import { SQLITE_CACHE } from '../os/worker-reads.js'
import { AppRunRecords } from './store/app-runs.js'
import { KeptRuns } from './store/kept-runs.js'
import { ChildOwnershipRecords } from './store/child-ownership.js'
import { GridRecords } from './store/grid.js'
import { HandoffMarkers } from './store/handoff-markers.js'
import { LinkedMachineRecords } from './store/linked-machines.js'
import { mailStoreOf, type MailStore } from './store/mailbox.js'
import { UserAppAdoptionRecords } from './store/user-app-adoption.js'
import { MessageRecords } from './store/messages.js'
import { SearchIndex } from './store/search-index.js'
import { ReportLinkRecords } from './store/report-links.js'
import { MigrationRunner } from './store/migrate-runner.js'
import type { SayStoreWork } from './store/store-work.js'
import { type MigrationStep } from './store/migrations/context.js'
import { migrationSteps } from './store/migrations/index.js'
import { ProjectRecords, ProjectRootsSignal } from './store/projects.js'
import { StoreRefusedError, storeTooNewMessage } from './store/reader-gate.js'
import { SessionRecords } from './store/sessions.js'
import { SettingsRecords } from './store/settings.js'
import { UsageRecords } from './store/usage-history.js'
import { TrashRecords } from './store/trash.js'
import { SubagentStepRecords } from './store/subagent-steps.js'
import { OLD_MAIL_WORDS_STEP, rewriteOldMailWords } from './store/old-mail-words.js'

export { StoreRefusedError, storeTooNewMessage }

const SCHEMA_PATH = shippedPath(
  [
    new URL('./schema.sql', import.meta.url),
    new URL('../../../protocol/src/schema/schema.sql', import.meta.url),
  ],
  'schema.sql not found',
)

export class Store extends MigrationRunner {
  protected db: Database.Database
  readonly projectRoots = new ProjectRootsSignal()
  readonly projects: ProjectRecords
  readonly sessions: SessionRecords
  readonly grid: GridRecords
  readonly messages: MessageRecords
  readonly handoffs: HandoffMarkers
  readonly trash: TrashRecords
  readonly subagentSteps: SubagentStepRecords
  readonly settings: SettingsRecords
  readonly appRuns: AppRunRecords
  readonly keptRuns: KeptRuns
  readonly children: ChildOwnershipRecords
  readonly mailbox: MailStore
  readonly machines: LinkedMachineRecords
  readonly usage: UsageRecords
  readonly reportLinks: ReportLinkRecords
  readonly adoption: UserAppAdoptionRecords

  constructor(
    protected readonly dbPath = ':memory:',
    protected readonly os: Os = realOs(),
    protected readonly sayWork: SayStoreWork = () => {},
  ) {
    super()
    const path = dbPath
    this.db = new Database(path)
    this.projects = new ProjectRecords(this.db, this.projectRoots)
    this.sessions = new SessionRecords(this.db)
    this.grid = new GridRecords(this.db)
    const index = new SearchIndex(this.db)
    this.messages = new MessageRecords(this.db, index, path, os)
    this.handoffs = new HandoffMarkers(this.db)
    this.settings = new SettingsRecords(this.db)
    this.subagentSteps = new SubagentStepRecords(this.db)
    this.appRuns = new AppRunRecords(this.db)
    this.keptRuns = new KeptRuns(this.db)
    this.children = new ChildOwnershipRecords(this.db)
    this.mailbox = mailStoreOf(this.db)
    this.trash = new TrashRecords(this.db, this.sessions, this.mailbox.messages, this.projectRoots, index)
    this.machines = new LinkedMachineRecords(this.db, this.settings)
    this.adoption = new UserAppAdoptionRecords(this.db, this.settings, this.projectRoots)
    this.usage = new UsageRecords(this.db)
    this.reportLinks = new ReportLinkRecords(this.db)
    try {
      this.refuseIfUnreadable()
      this.db.pragma('journal_mode = WAL')
      this.db.pragma('foreign_keys = ON')
      this.db.pragma('synchronous = FULL')
      this.db.pragma('busy_timeout = 5000')
      this.db.pragma(SQLITE_CACHE)
      this.db.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT}`)
      const build = () => {
        this.db.exec(readFileSync(SCHEMA_PATH, 'utf8'))
        this.migrate()
      }
      if (this.isNew) this.inOneCommit(build)
      else build()
      if (this.schemaVersion >= OLD_MAIL_WORDS_STEP && this.schemaVersion <= this.latestKnownVersion) rewriteOldMailWords(this.db)
    } catch (e) {
      this.db.close()
      throw e
    }
    this.checkpoint()
  }

  together<T>(write: () => T): T {
    return this.db.transaction(write)()
  }

  checkpoint(): boolean {
    if (!this.db.open) return false
    const wait = pragmaNumber(this.db, 'busy_timeout')
    try {
      this.db.pragma('busy_timeout = 0')
      const answer: unknown = this.db.pragma('wal_checkpoint(TRUNCATE)')
      const row: unknown = Array.isArray(answer) ? answer[0] : undefined
      return isObj(row) && row.busy === 0
    } catch {
      return false
    } finally {
      this.db.pragma(`busy_timeout = ${wait}`)
    }
  }

  protected migrationSteps(): MigrationStep[] {
    return migrationSteps({
      getDb: () => this.db,
      vacuumAfterStep: (report) => this.vacuumAfterStep(report),
    })
  }

  get schemaVersion(): number {
    return pragmaNumber(this.db, 'user_version')
  }

  close() {
    void this.messages.stopSearches()
    this.checkpoint()
    this.db.close()
  }
}

const WAL_SIZE_LIMIT = 64 * 1024 * 1024
