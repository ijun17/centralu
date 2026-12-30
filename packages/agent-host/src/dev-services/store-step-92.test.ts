import { describe, expect, it } from 'vitest'
import { all, close, open, session, storeFile } from './store-mirrored-names.test-helpers.js'

describe('store step 92', () => {
  it('ends the use of the old profile columns: what an older build writes there on a step back changes no session, and coming forward again runs nothing', () => {
    const file = storeFile()
    const first = open(91, file)
    first.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    session(first, 'one', null)
    session(first, 'two', 'notes')
    const listed = first.sessions.listSessions()
    close(first)
    close(open(92, file))

    const back = open(91, file)
    expect(back.migrationsRun).toBe(0)
    back.raw.exec(`UPDATE sessions SET scope_session_ids = '["one"]', role_append = 'You build it.', name = 'renamed' WHERE id = 'two'`)
    close(back)

    const again = open(92, file)
    expect(again.migrationsRun).toBe(0)
    expect(again.sessions.listSessions()).toEqual(listed.map((s) => (s.id === 'two' ? { ...s, name: 'renamed' } : s)))
    again.sessions.upsertSession(again.sessions.listSessions().find((s) => s.id === 'two')!)
    expect(all(again, `SELECT id, scope_session_ids AS scope, role_append AS role FROM sessions ORDER BY id`)).toEqual([
      { id: 'one', scope: null, role: null },
      { id: 'two', scope: '["one"]', role: 'You build it.' },
    ])
  })
})
