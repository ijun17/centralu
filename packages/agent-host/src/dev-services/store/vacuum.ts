import { bytesText } from '../../kernel/bytes-text.js'
import type Database from 'better-sqlite3'
import { errorMessage } from '@cc/protocol'
import { pragmaNumber } from './rows.js'
import { readStoreKey, writeStoreKey } from './store-keys.js'

export const VACUUM_FREE_BYTES = 16 * 1024 * 1024

export type VacuumDone = { before: number; after: number; ms: number }

export const VACUUM_OWED_KEY = 'vacuum_owed'

export class OwedVacuum {
  constructor(private readonly db: Database.Database) {}

  get vacuumOwed(): boolean {
    return readStoreKey(this.db, VACUUM_OWED_KEY) !== null
  }

  runOwedVacuum(why?: string): VacuumDone | null {
    const pageSize = pragmaNumber(this.db, 'page_size')
    const size = () => pragmaNumber(this.db, 'page_count') * pageSize
    const before = size()
    const t0 = Date.now()
    try {
      this.db.exec('VACUUM')
    } catch (err) {
      const free = pragmaNumber(this.db, 'freelist_count') * pageSize
      console.error(`[store] could not vacuum; ${bytesText(free)} stay free in the file: ${errorMessage(err)}`)
      return null
    } finally {
      writeStoreKey(this.db, VACUUM_OWED_KEY, null)
    }
    const done = { before, after: size(), ms: Date.now() - t0 }
    if (why) console.error(`[store] vacuumed ${bytesText(done.before)} -> ${bytesText(done.after)} (${done.ms}ms): ${why}`)
    return done
  }
}
