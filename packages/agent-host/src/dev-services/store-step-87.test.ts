import { describe, expect, it } from 'vitest'
import { all, close, counts, expectBothNamesEqual, open, removeUse, session, setGrid, storeFile, use, type Build } from './store-mirrored-names.test-helpers.js'

const RUN = `id, kind, tool, caller_kind, status, args_digest, args_summary, created_at`
const RECORD = `session_id, session_name, tool, status, request, answer, started_at, kept_at`

const WRITES = [
  ['runs', (n: string) => `INSERT INTO ${n}_runs (${RUN}, ${n}_id) VALUES ('r', 'tool', 't', 'person', 'ok', '', '', 1, 'notes')`, `SET error = 'x'`],
  ['run_failures', (n: string) => `INSERT OR REPLACE INTO ${n}_run_failures (run_id, ${n}_id, args, created_at) VALUES ('r', 'notes', '{}', 1)`, `SET result = 'x'`],
  ['run_records', (n: string) => `INSERT INTO ${n}_run_records (run_id, ${n}_id, ${n}_name, ${RECORD}) VALUES ('r', 'notes', 'Notes', 's', 'S', 't', 'ok', '', '', 1, 1)`, `SET answer = 'x'`],
  ['run_messages', (n: string) => `INSERT INTO ${n}_run_messages (run_id, seq, role, kind, payload, ts) VALUES ('r', 1, 'user', 'text', '{}', 1)`, `SET payload = 'x'`],
  ['run_subagent_messages', (n: string) => `INSERT INTO ${n}_run_subagent_messages (run_id, parent_call_id, seq, role, kind, payload, ts) VALUES ('r', 'c', 1, 'user', 'text', '{}', 1)`, `SET payload = 'x'`],
] as const

const KEYS = [
  ['apps.viewPorts', 'miniapps.viewPorts'],
  ['app_off:p1/notes', 'miniapp_off:p1/notes'],
  ['session_apps:s1', 'session_miniapps:s1'],
  ['session_app_names:s1', 'session_miniapp_names:s1'],
] as const

const PANEL_COLUMNS = ['id', 'machine'] as const

const values = (s: Build, table: string, column: string) => all(s, `SELECT ${column} AS v FROM ${table} ORDER BY rowid`).map((r) => r.v)

describe.each([
  ['the old names', 'app', 'miniapp'],
  ['the new names', 'miniapp', 'app'],
] as const)('store step 87: a write under %s', (_what, side, other) => {
  describe.each(['OFF', 'ON'])('with recursive triggers %s', (recursive) => {
    const opened = () => {
      const s = open(87, storeFile())
      s.raw.pragma(`recursive_triggers = ${recursive}`)
      return s
    }

    it.each(WRITES)('reaches the other name of %s: added, added again, changed and deleted', (table, insert, set) => {
      const s = opened()
      s.plain(insert(side)).run()
      expectBothNamesEqual(s)
      expect(all(s, `SELECT * FROM ${other}_${table}`)).toHaveLength(1)

      s.plain(`UPDATE ${side}_${table} ${set}`).run()
      expectBothNamesEqual(s)
      expect(values(s, `${other}_${table}`, set.split(' ')[1]!)).toEqual(['x'])

      s.plain(insert(side).replace(/^INSERT( OR REPLACE)? INTO/, 'INSERT OR REPLACE INTO')).run()
      expectBothNamesEqual(s)
      expect(values(s, `${other}_${table}`, set.split(' ')[1]!)).not.toEqual(['x'])

      expect(s.plain(`DELETE FROM ${side}_${table}`).run().changes).toBe(1)
      expect(all(s, `SELECT * FROM ${other}_${table}`)).toEqual([])
    })

    it('reaches the other name of a session’s and a panel’s columns: set, changed and emptied', () => {
      const s = opened()
      s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
      session(s, 's1', null)
      setGrid(s, [])
      s.plain(`INSERT INTO sessions (id, project_id, tool, name, created_at, ${side}_id) VALUES ('s2', NULL, 'claude', 's2', 1, 'notes')`).run()
      s.plain(`INSERT INTO grid_layout (panel_key, kind, position, remote_${side}_id, ${side}_machine) VALUES ('k', 'app', 0, 'board', 'm1')`).run()
      expect(all(s, `SELECT ${other}_id AS v FROM sessions ORDER BY id`)).toEqual([{ v: null }, { v: 'notes' }])
      expect(all(s, `SELECT remote_${other}_id AS id, ${other}_machine AS machine FROM grid_layout`)).toEqual([{ id: 'board', machine: 'm1' }])
      for (const value of ['board', null]) {
        s.plain(`UPDATE sessions SET ${side}_id = ?`).run(value)
        s.plain(`UPDATE grid_layout SET ${side}_id = ?, remote_${side}_id = ?, ${side}_machine = ?`).run(value, value, value)
        expect(values(s, 'sessions', `${other}_id`)).toEqual([value, value])
        for (const column of PANEL_COLUMNS) expect(values(s, 'grid_layout', `${other}_${column}`)).toEqual([value])
        expectBothNamesEqual(s)
      }
    })
  })
})

describe.each(['OFF', 'ON'])('store step 87: a setting, with recursive triggers %s', (recursive) => {
  it.each(KEYS)('has the same value under %s and %s, whichever is written', (old, name) => {
    const s = open(87, storeFile())
    s.raw.pragma(`recursive_triggers = ${recursive}`)
    for (const [key, other] of [[old, name], [name, old]] as const) {
      for (const value of ['1', '2', '2']) {
        s.settings.setAppSetting(key, value)
        expect(s.settings.appSetting(other)).toBe(value)
      }
      s.plain(`UPDATE app_settings SET value = '3' WHERE key = ?`).run(key)
      expect(s.settings.appSetting(other)).toBe('3')
      s.settings.deleteAppSetting(key)
      expect(all(s, `SELECT key FROM app_settings WHERE key IN ('${old}', '${name}')`)).toEqual([])
    }
  })
})

describe('store step 87: a store that goes forward, back and forward again', () => {
  it('holds what each build wrote, and nothing either one deleted comes back', async () => {
    const file = storeFile()
    const first = open(86, file)
    use(first, 'a')
    use(first, 'b')
    await removeUse(first, 'a')
    expectBothNamesEqual(first)
    close(first)

    const forward = open(87, file)
    expect(forward.migrationsRun).toBe(1)
    expectBothNamesEqual(forward)
    use(forward, 'c')
    use(forward, 'd')
    await removeUse(forward, 'b')
    await removeUse(forward, 'c')
    expectBothNamesEqual(forward)
    close(forward)

    const back = open(86, file)
    expect(back.migrationsRun).toBe(0)
    expect(back.appRuns.listAppRuns('p1', 'notes', 50).map((r) => r.id)).toEqual(['d-error', 'd-ok'])
    expect(back.settings.settingKeys('app_off:')).toEqual(['app_off:p1/d'])
    expect(back.settings.settingKeys('session_apps:')).toEqual(['session_apps:made-d'])
    expect(back.grid.listGridView()).toEqual([])
    use(back, 'e')
    await removeUse(back, 'd')
    setGrid(back, [{ projectId: 'p1', appId: 'notes' }])
    expectBothNamesEqual(back)
    close(back)

    const again = open(87, file)
    expect(again.migrationsRun).toBe(0)
    expect(counts(again)).toEqual([2, 2, 2, 2, 2])
    expect(again.appRuns.listAppRuns('p1', 'notes', 50).map((r) => r.id)).toEqual(['e-error', 'e-ok'])
    expect(again.settings.settingKeys('miniapp_off:')).toEqual(['miniapp_off:p1/e'])
    expect(again.settings.settingKeys('session_miniapps:')).toEqual(['session_miniapps:made-e'])
    expect(again.grid.listGridView()).toEqual([{ kind: 'app', projectId: 'p1', appId: 'notes' }])
    expectBothNamesEqual(again)
  })

  it('writes a session row once when its mini app did not change', () => {
    const s = open(87)
    use(s, 'one')
    const written = (write: () => void) => {
      const total = () => Number(all(s, `SELECT total_changes() AS n`)[0]?.n)
      const at = total()
      write()
      return total() - at
    }
    expect(written(() => session(s, 'made-one', 'notes'))).toBe(1)
    expect(written(() => session(s, 'made-one', 'board'))).toBe(2)
  })
})

describe('the key of a mini app’s panel', () => {
  it('has the new prefix, except in the user folder, where the previous build’s adoption looks for the old one', () => {
    const s = open(87)
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    setGrid(s, [{ projectId: 'p1', appId: 'notes' }, { projectId: 'm1.p2', appId: 'board', machine: 'm1' }, { projectId: null, appId: 'tool', machine: 'm1' }, { projectId: null, appId: 'timer' }])
    expect(values(s, 'grid_layout', 'panel_key')).toEqual(['miniapp:p1/notes', 'miniapp:m1.p2/board', 'miniapp:m1:_user/tool', 'app:_user/timer'])
  })
})
