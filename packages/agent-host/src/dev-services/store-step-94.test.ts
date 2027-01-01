import { describe, expect, it } from 'vitest'
import { all, close, counts, open, removeUse, storeFile, use, type Build, type Row } from './store-mirrored-names.test-helpers.js'

const RUN_TABLES = ['runs', 'run_failures', 'run_records', 'run_messages', 'run_subagent_messages']

const rowsOf = (s: Build, names: 'app' | 'miniapp'): Record<string, Row[]> => Object.fromEntries(RUN_TABLES.map((t) => [t, all(s, `SELECT rowid, * FROM ${names}_${t} ORDER BY rowid`)]))
const NO_ROWS = Object.fromEntries(RUN_TABLES.map((t) => [t, []]))
const runsOf = (s: Build) => s.appRuns.listAppRuns('p1', 'notes', 50).map((r) => r.id)

describe('store step 94: a mini app’s run is kept once', () => {
  it('the new tables hold every row they held, the old ones none, and only a row without its double stays', () => {
    const file = storeFile()
    const before = open(93, file)
    use(before, 'a')
    use(before, 'b')
    before.raw.exec(`DROP TRIGGER miniapp_run_messages_added; INSERT INTO app_run_messages (run_id, seq, role, kind, payload, ts) VALUES ('a-ok', 2, 'user', 'text', '{}', 1)`)
    const held = rowsOf(before, 'miniapp')
    const alone = all(before, `SELECT rowid, * FROM app_run_messages WHERE run_id = 'a-ok' AND seq = 2`)
    expect([counts(before), alone.length]).toEqual([[4, 4, 4, 4, 4], 1])
    close(before)

    const s = open(94, file)
    expect(s.migrationsRun).toBe(1)
    expect(rowsOf(s, 'miniapp')).toEqual(held)
    expect(rowsOf(s, 'app')).toEqual({ ...NO_ROWS, run_messages: alone })
  })

  it('what is deleted for good is in neither table, and a call writes its row alone', async () => {
    const file = storeFile()
    const before = open(93, file)
    use(before, 'old')
    close(before)

    const s = open(94, file)
    use(s, 'new')
    expect(rowsOf(s, 'app')).toEqual(NO_ROWS)
    await removeUse(s, 'old')
    expect(runsOf(s)).toEqual(['new-error', 'new-ok'])
    await removeUse(s, 'new')
    expect([rowsOf(s, 'miniapp'), rowsOf(s, 'app')]).toEqual([NO_ROWS, NO_ROWS])
  })
})
