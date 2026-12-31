import { z } from 'zod'
import type { Os } from '../../os/port.js'
import { parseJson, readJsonList } from '../../kernel/json.js'
import { type MigrationStep } from './migrations/context.js'
import { ReaderGate } from './reader-gate.js'
import { type CopySkipped, StoreCopies } from './store-copy.js'
import type { StoreWork } from '@cc/protocol'
import type { SayStoreWork } from './store-work.js'
import { readStoreKey, writeStoreKey } from './store-keys.js'
import { OwedVacuum, VACUUM_OWED_KEY, type VacuumDone } from './vacuum.js'

const DEFERRED_KEY = 'deferred_migrations'
const DeferredStep = z.number().int().positive()

export abstract class MigrationRunner extends ReaderGate {
  abstract get schemaVersion(): number

  migrationsRun = 0

  protected abstract readonly os: Os

  copySkipped: CopySkipped | null = null

  protected abstract readonly sayWork: SayStoreWork

  protected migrate(): void {
    const current = this.schemaVersion
    const steps = this.migrationSteps()
    const stored = this.storedMinReader()
    let floor = stored ?? Math.max(0, ...steps.filter((s) => s.breaksOlderReaders && s.to <= current).map(floorOfStep))
    if (stored === null) {
      const unreadable = this.unreadableMinReader()
      if (unreadable !== null) {
        console.error(
          `[store] app_settings.min_reader_version in ${this.dbPath} held ${JSON.stringify(unreadable.slice(0, 40))}, not a store version; worked out again from the steps this store has run: ${floor}`,
        )
      }
      this.writeMinReader(floor)
    }

    const t0 = Date.now()
    const deferred = new Set(this.storedDeferred())
    const owed = steps.filter((s) => s.to <= current && deferred.has(s.to)).map((s) => s.to)
    this.sayUnreadableDeferred()
    const copies = current > 0 && this.dbPath !== ':memory:' ? new StoreCopies(this.os, this.db, this.dbPath) : null
    copies?.sweep()
    const work = copies ? new WorkSaid(this.sayWork, this.os, this.dbPath) : null
    let copied = false
    try {
      for (const step of steps) {
        const due = current < step.to || deferred.has(step.to)
        if (!due) continue
        if (copies && step.breaksOlderReaders && !copied) {
          work?.say('copy', step.to)
          this.copySkipped = copies.copyBefore(step.to)
          copied = true
        }
        work?.say('update', step.to)
        floor = this.runStep(step, floor, (left) => {
          if (step.to > this.schemaVersion) this.db.pragma(`user_version = ${step.to}`)
          if (left) this.writeDeferred([...deferred.add(step.to)])
          else if (deferred.delete(step.to)) this.writeDeferred([...deferred])
        })
      }
      this.afterCommit(() => {
        if (!this.vacuumOwed) return
        work?.say('update', this.schemaVersion)
        this.runOwedVacuum('a host stopped during it left it owed')
      })
    } finally {
      work?.done()
    }
    this.afterCommit(() => {
      if (this.migrationsRun === 0 || this.dbPath === ':memory:') return
      console.error(
        `[store] migrated v${current} → v${this.schemaVersion} (${this.migrationsRun} steps${owed.length > 0 ? `, ${owed.map((v) => `v${v}`).join(' ')} left for later` : ''}, ${Date.now() - t0}ms)`,
      )
    })
    if (current > this.latestKnownVersion && this.dbPath !== ':memory:') {
      console.error(
        `[store] v${current} was written by a newer Centralu; this one knows up to v${this.latestKnownVersion} and ` +
          `opens it without migrating (it can be read from v${floor} on)`,
      )
    }
  }

  private runStep(step: MigrationStep, floor: number, record: (left: boolean) => void): number {
    const raise = step.breaksOlderReaders && floorOfStep(step) > floor
    this.inOneCommit(() => {
      if (raise) this.writeMinReader(floorOfStep(step))
      record(step.run() === 'later')
    })
    this.migrationsRun += 1
    return raise ? floorOfStep(step) : floor
  }

  protected inOneCommit(write: () => void): void {
    if (this.pendingCommit) return write()
    const later: (() => void)[] = (this.pendingCommit = [])
    try {
      this.db.transaction(write)()
    } finally {
      this.pendingCommit = null
    }
    for (const work of later) work()
  }

  private pendingCommit: (() => void)[] | null = null
  private afterCommit(work: () => void): void {
    if (this.pendingCommit) this.pendingCommit.push(work)
    else work()
  }

  protected vacuumAfterStep(report?: (done: VacuumDone) => void): void {
    writeStoreKey(this.db, VACUUM_OWED_KEY, '1')
    this.afterCommit(() => {
      const done = this.runOwedVacuum()
      if (done) report?.(done)
    })
  }

  get vacuumOwed(): boolean {
    return new OwedVacuum(this.db).vacuumOwed
  }

  private runOwedVacuum(why?: string): VacuumDone | null {
    return new OwedVacuum(this.db).runOwedVacuum(why)
  }

  private storedDeferred(): number[] {
    return readJsonList(readStoreKey(this.db, DEFERRED_KEY), DeferredStep)
  }

  private sayUnreadableDeferred(): void {
    const raw = readStoreKey(this.db, DEFERRED_KEY)
    if (raw === null) return
    const list = parseJson(raw)
    if (Array.isArray(list) && list.every((x) => DeferredStep.safeParse(x).success)) return
    console.error(
      `[store] app_settings.${DEFERRED_KEY} in ${this.dbPath} holds ${JSON.stringify(raw.slice(0, 80))}, not a list of steps; a step it named that a host swap left for later will not run`,
    )
  }

  private writeDeferred(steps: number[]): void {
    writeStoreKey(this.db, DEFERRED_KEY, steps.length === 0 ? null : JSON.stringify([...steps].sort((a, b) => a - b)))
  }
}

class WorkSaid {
  private now: StoreWork | null = null

  constructor(
    private readonly tell: SayStoreWork,
    private readonly os: Os,
    private readonly dbPath: string,
  ) {}

  say(doing: StoreWork['doing'], step: number): void {
    const since = this.now?.doing === doing ? this.now.since : this.os.clock.now()
    this.now = { doing, step, bytes: this.bytes(), since }
    this.tell(this.now)
  }

  done(): void {
    if (this.now) this.tell(null)
    this.now = null
  }

  private bytes(): number {
    const size = (path: string) => this.os.files.statSync(path, { throwIfNoEntry: false })?.size ?? 0
    try {
      return size(this.dbPath) + size(`${this.dbPath}-wal`)
    } catch {
      return 0
    }
  }
}

function floorOfStep(step: MigrationStep): number {
  return Math.min(step.minReader ?? step.to, step.to)
}
