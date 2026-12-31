import type Database from 'better-sqlite3'
import { errorMessage } from '@cc/protocol'
import { bytesText } from '../../kernel/bytes-text.js'
import { isObj } from '../../kernel/json-value.js'
import type { Os } from '../../os/port.js'
import { DAY_MS } from '../../kernel/time-constants.js'

const COPY_KEPT_MS = 14 * DAY_MS

export const FREE_STORE_SIZES = 2

const PARTIAL = '.partial'
const UNFINISHED = new RegExp(`\\${PARTIAL}(-journal)?$`)

export type CopySkipped = { step: number; reason: 'low_disk'; free: number; needed: number } | { step: number; reason: 'failed' }

export class StoreCopies {
  private readonly dir: string
  private readonly prefix: string

  constructor(
    private readonly os: Os,
    private readonly db: Database.Database,
    private readonly dbPath: string,
  ) {
    const { path } = os.paths
    this.dir = path.dirname(dbPath)
    this.prefix = `${path.basename(dbPath, path.extname(dbPath))}.before-`
  }

  sweep(): void {
    const now = this.os.clock.now()
    for (const name of this.names()) {
      if (UNFINISHED.test(name)) {
        this.remove(name, 'a host stopped while writing it')
        continue
      }
      if (now - this.writtenAt(name) > COPY_KEPT_MS) this.remove(name, 'it is older than 14 days')
    }
  }

  private writtenAt(name: string): number {
    try {
      return this.os.files.statSync(this.at(name)).mtimeMs
    } catch {
      return this.os.clock.now()
    }
  }

  copyBefore(step: number): CopySkipped | null {
    const name = `${this.prefix}${step}.db`
    if (this.holdsTheStoreAsItIs(name)) {
      console.error(`[store] ${name} is kept as the copy before step ${step}: an earlier start wrote it, and the store has not changed since`)
    } else {
      const skipped = this.write(name, step)
      if (skipped) return skipped
    }
    try {
      this.os.files.fsyncDirSync(this.dir)
    } catch (err) {
      console.error(`[store] the name of ${name} could not be synced to the disk, so a power cut now could lose the copy: ${errorMessage(err)}`)
    }
    return null
  }

  private holdsTheStoreAsItIs(name: string): boolean {
    const stat = (path: string) => this.os.files.statSync(path, { throwIfNoEntry: false })
    try {
      const copy = stat(this.at(name))
      if (!copy?.isFile() || (stat(this.dbPath)?.mtimeMs ?? Infinity) > copy.mtimeMs) return false
      const wal = stat(`${this.dbPath}-wal`)
      return !wal?.size || wal.mtimeMs <= copy.mtimeMs || !this.walHoldsCommits()
    } catch {
      return false
    }
  }

  private walHoldsCommits(): boolean {
    const answer: unknown = this.db.pragma('wal_checkpoint(PASSIVE)')
    const row: unknown = Array.isArray(answer) ? answer[0] : undefined
    return !(isObj(row) && row.log === 0)
  }

  private write(name: string, step: number): CopySkipped | null {
    const { files, clock } = this.os
    const partial = this.at(name + PARTIAL)
    const t0 = clock.now()
    try {
      const store = files.statSync(this.dbPath)
      const size = store.size + (files.statSync(`${this.dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 0)
      const needed = FREE_STORE_SIZES * size
      const free = files.freeBytesSync(this.dir)
      if (free !== null && free < needed) {
        console.error(
          `[store] no copy before step ${step}: the disk has ${bytesText(free)} free and the copy is made with ${bytesText(needed)} (twice the store); the step runs without one`,
        )
        return { step, reason: 'low_disk', free, needed }
      }
      console.error(`[store] copying the store (${bytesText(size)}) to ${this.at(name)} before step ${step}, which an older Centralu cannot read past`)
      const mode = store.mode & 0o777
      const made = files.openSync(partial, 'wx', mode)
      try {
        if (this.os.traits.modesGuardFiles) files.fchmodSync(made, mode)
      } finally {
        files.closeSync(made)
      }
      this.db.prepare('VACUUM INTO ?').run(partial)
      const written = files.openSync(partial, 'r+')
      try {
        files.fsyncSync(written)
      } finally {
        files.closeSync(written)
      }
      files.renameSync(partial, this.at(name))
    } catch (err) {
      console.error(`[store] no copy before step ${step}: ${errorMessage(err)}; the step runs without one`)
      for (const left of this.names()) if (UNFINISHED.test(left)) this.remove(left, 'the copy failed')
      return { step, reason: 'failed' }
    }
    console.error(`[store] copied in ${clock.now() - t0}ms; the copy is deleted after 14 days`)
    return null
  }

  private at(name: string): string {
    return this.os.paths.path.join(this.dir, name)
  }

  private names(): string[] {
    try {
      return this.os.files.readdirSync(this.dir).filter((name) => {
        const whole = name.replace(UNFINISHED, '')
        return whole.startsWith(this.prefix) && /^\d+\.db$/.test(whole.slice(this.prefix.length))
      })
    } catch (err) {
      console.error(`[store] could not look for copies of the store in ${this.dir}: ${errorMessage(err)}`)
      return []
    }
  }

  private remove(name: string, why: string): void {
    try {
      if (!this.os.files.existsSync(this.at(name))) return
      this.os.files.rmSync(this.at(name), { force: true })
      console.error(`[store] deleted ${name}: ${why}`)
    } catch (err) {
      console.error(`[store] could not delete ${name} (${why}): ${errorMessage(err)}`)
    }
  }
}
