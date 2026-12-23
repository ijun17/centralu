import { describe, expect, it } from 'vitest'
import { all, close, counts, expectBothNamesEqual, open, removeUse, session, storeFile, use } from './store-mirrored-names.test-helpers.js'

describe('store step 86: the mini app names beside the app names', () => {
  it('carries what a store already holds', () => {
    const file = storeFile()
    const before = open(85, file)
    use(before, 'old')
    close(before)

    const after = open(86, file)
    expect(counts(after)).toEqual([2, 2, 2, 2, 2])
    expect(all(after, `SELECT panel_key, miniapp_id, remote_miniapp_id, miniapp_machine FROM grid_layout ORDER BY position`)).toEqual([
      { panel_key: 'app:p1/notes', miniapp_id: 'notes', remote_miniapp_id: null, miniapp_machine: null },
      { panel_key: 'app:m1.p2/board', miniapp_id: null, remote_miniapp_id: 'board', miniapp_machine: 'm1' },
    ])
    expect(after.settings.appSetting('session_miniapps:made-old')).toBe('[{"appId":"old"}]')
    expectBothNamesEqual(after)
  })

  it('keeps both names equal through every write, and through what the previous build writes and deletes after going back', async () => {
    const file = storeFile()
    const first = open(86, file)
    use(first, 'new')
    expect(counts(first)).toEqual([2, 2, 2, 2, 2])
    expectBothNamesEqual(first)
    close(first)

    const previous = open(85, file)
    expect(previous.migrationsRun).toBe(0)
    use(previous, 'back')
    await removeUse(previous, 'new')
    session(previous, 'made-back', 'board')
    close(previous)

    const again = open(86, file)
    expect(again.migrationsRun).toBe(0)
    expect(counts(again)).toEqual([2, 2, 2, 2, 2])
    expect(all(again, `SELECT miniapp_id FROM sessions WHERE id = 'made-back'`)).toEqual([{ miniapp_id: 'board' }])
    expect(again.settings.appSetting('session_miniapps:made-new')).toBeNull()
    expectBothNamesEqual(again)
  })

  it('writes a session row once when its mini app did not change', () => {
    const s = open(86)
    use(s, 'one')
    const written = (write: () => void) => {
      const total = () => Number(all(s, `SELECT total_changes() AS n`)[0]?.n)
      const at = total()
      write()
      return total() - at
    }
    expect(written(() => session(s, 'made-one', 'notes'))).toBe(1)
    expect(written(() => s.sessions.setSessionOrder(['made-one']))).toBe(1)
    expect(written(() => session(s, 'made-one', 'board'))).toBe(2)
  })

  it('a step that stops halfway leaves the store as the previous build wrote it, and the next open finishes it', () => {
    const file = storeFile()
    const before = open(85, file)
    use(before, 'old')
    before.raw.exec(`CREATE TRIGGER stop_halfway BEFORE UPDATE ON grid_layout BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    close(before)

    expect(() => open(86, file)).toThrow('disk full')

    const previous = open(85, file)
    expect(previous.schemaVersion).toBe(85)
    expect(all(previous, `SELECT name FROM sqlite_schema WHERE name LIKE '%miniapp%'`)).toEqual([])
    previous.raw.exec(`DROP TRIGGER stop_halfway`)
    close(previous)
    expectBothNamesEqual(open(86, file))
  })
})
