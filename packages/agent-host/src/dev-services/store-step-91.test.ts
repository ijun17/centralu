import { describe, expect, it } from 'vitest'
import { StoreRefusedError } from './store.js'
import { all, close, open, session, storeFile, type Build } from './store-mirrored-names.test-helpers.js'

const columns = (s: Build) => all(s, `SELECT name FROM pragma_table_info('sessions')`).map((c) => c.name)

function at90(): string {
  const file = storeFile()
  const s = open(90, file)
  s.raw.exec(`ALTER TABLE sessions ADD COLUMN last_read_seq INTEGER NOT NULL DEFAULT 0`)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  session(s, 'one', null)
  session(s, 'two', 'notes')
  close(s)
  return file
}

describe('store step 91', () => {
  it('drops the number of the last row read and keeps every other column of every session', () => {
    const file = at90()
    const before = open(90, file)
    const kept = all(before, `SELECT * FROM sessions ORDER BY id`).map(({ last_read_seq: _gone, ...row }) => row)
    close(before)

    const s = open(91, file)
    expect(s.migrationsRun).toBe(1)
    expect(columns(s)).not.toContain('last_read_seq')
    expect(all(s, `SELECT * FROM sessions ORDER BY id`)).toEqual(kept)
    expect(kept).toHaveLength(2)
  })

  it('leaves a store the build at step 90 still reads and writes, and the build before it refuses', () => {
    const file = at90()
    close(open(91, file))

    const previous = open(90, file)
    session(previous, 'three', null)
    expect(previous.sessions.listSessions().map((x) => x.id).sort()).toEqual(['one', 'three', 'two'])
    close(previous)
    expect(() => open(89, file)).toThrow(StoreRefusedError)
  })
})
