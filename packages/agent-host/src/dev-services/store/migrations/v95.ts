import { bytesText } from '../../../kernel/bytes-text.js'
import { parseJson } from '../../../kernel/json.js'
import { pragmaNumber } from '../rows.js'
import { packOutput } from '../tool-output.js'
import { VACUUM_FREE_BYTES } from '../vacuum.js'
import { MigrationRange, type MigrationStep } from './context.js'

const TABLES = ['messages', 'subagent_messages'] as const
const SLICE = 250

export class StepsV95 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 95,
        breaksOlderReaders: false,
        heavy: true,
        run: () => {
          for (const table of TABLES) this.addColumn(table, 'output', 'BLOB')
          return this.packStoredOutputs()
        },
      },
    ]
  }

  private packStoredOutputs(): 'later' | void {
    const needed = pragmaNumber(this.db, 'page_count') * pragmaNumber(this.db, 'page_size')
    const free = this.freeDisk()
    if (free !== null && free < needed) {
      console.error(`[store] stored tool outputs stay as they are until a start with ${bytesText(needed)} free on the disk; it has ${bytesText(free)}`)
      return 'later'
    }
    const t0 = Date.now()
    const saved = TABLES.reduce((n, table) => n + this.packTable(table), 0)
    if (saved === 0) return
    this.db.exec(`UPDATE sessions SET trash = json_remove(trash, '$.bytes') WHERE deleted_at IS NOT NULL AND json_valid(trash)`)
    console.error(`[store] packed the stored tool outputs, ${bytesText(saved)} smaller (${Date.now() - t0}ms)`)
    if (saved < VACUUM_FREE_BYTES) return
    this.vacuumAfterStep(({ before, after, ms }) => console.error(`[store] vacuumed ${bytesText(before)} -> ${bytesText(after)} (${ms}ms)`))
  }

  private packTable(table: (typeof TABLES)[number]): number {
    const pick = this.db.prepare<unknown[], { rowid: number; payload: string }>(
      `SELECT rowid, payload FROM ${table} WHERE rowid > ? AND kind = 'tool_result' AND output IS NULL ORDER BY rowid LIMIT ${SLICE}`,
    )
    const put = this.db.prepare(`UPDATE ${table} SET payload = ?, output = ? WHERE rowid = ?`)
    let saved = 0
    let last = Number.MIN_SAFE_INTEGER
    for (let rows = pick.all(last); rows.length > 0; rows = pick.all(last)) {
      for (const { rowid, payload } of rows) {
        last = rowid
        const read = parseJson(payload)
        const next = JSON.stringify(read) === payload ? packOutput('tool_result', read) : null
        if (!next?.output) continue
        put.run(next.payload, next.output, rowid)
        saved += Buffer.byteLength(payload) - Buffer.byteLength(next.payload) - next.output.length
      }
    }
    return saved
  }
}
