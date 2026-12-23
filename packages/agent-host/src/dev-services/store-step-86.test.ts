import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { SessionInfo } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'
import { keepOldRun } from './store/kept-runs.test-helpers.js'

let newest = 86

class Build extends Store {
  protected override migrationSteps(): MigrationStep[] {
    return super.migrationSteps().filter((s) => s.to <= newest)
  }

  get raw(): Database.Database {
    return this.db
  }
}

const stores: Build[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) await removeTree(d)
})

function open(version: number, file?: string): Build {
  newest = version
  try {
    const s = new Build(file)
    stores.push(s)
    return s
  } finally {
    newest = 86
  }
}

function close(s: Build): void {
  stores.splice(stores.indexOf(s), 1)
  s.close()
}

function storeFile(): string {
  const dir = tempRoot('cc-step-86-')
  dirs.push(dir)
  return `${dir}/store.db`
}

type Row = Record<string, unknown>
const all = (s: Build, sql: string): Row[] => s.raw.prepare<unknown[], Row>(sql).all()
const renamed = (rows: Row[]): Row[] => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace('app_', 'miniapp_'), v])))

const TABLES = [
  ['runs', 'id'],
  ['run_failures', 'run_id'],
  ['run_records', 'run_id'],
  ['run_messages', 'run_id, seq'],
  ['run_subagent_messages', 'run_id, parent_call_id, seq'],
] as const

function expectInStep(s: Build): void {
  for (const [name, by] of TABLES) {
    expect(all(s, `SELECT * FROM miniapp_${name} ORDER BY ${by}`), name).toEqual(renamed(all(s, `SELECT * FROM app_${name} ORDER BY ${by}`)))
  }
  expect(all(s, `SELECT id FROM sessions WHERE miniapp_id IS NOT app_id`)).toEqual([])
  expect(all(s, `SELECT panel_key FROM grid_layout WHERE miniapp_id IS NOT app_id OR remote_miniapp_id IS NOT remote_app_id OR miniapp_machine IS NOT app_machine`)).toEqual([])
  const settings = (from: string) => all(s, `SELECT key, value FROM app_settings WHERE key GLOB '${from}*' ORDER BY key`)
  expect(settings('session_miniapps:')).toEqual(settings('session_apps:').map((r) => ({ ...r, key: String(r.key).replace('session_apps:', 'session_miniapps:') })))
  expect(settings('session_miniapp_names:')).toEqual(settings('session_app_names:').map((r) => ({ ...r, key: String(r.key).replace('session_app_names:', 'session_miniapp_names:') })))
  expect(settings('miniapp_off:')).toEqual(settings('app_off:').map((r) => ({ ...r, key: String(r.key).replace('app_off:', 'miniapp_off:') })))
  expect(s.settings.appSetting('miniapps.viewPorts')).toBe(s.settings.appSetting('apps.viewPorts'))
}

const counts = (s: Build) => TABLES.map(([name]) => all(s, `SELECT count(*) AS n FROM miniapp_${name}`)[0]?.n)

function begin(s: Build, id: string, createdAt: number, projectId: string | null = 'p1'): void {
  s.appRuns.beginAppRun({
    id, projectId, appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'session', callerSessionId: 'main', parentRunId: null,
    status: 'running', durationMs: null, argsDigest: 'd', argsSummary: 'a', error: null, createdAt, sessionId: null,
  })
}

function session(s: Build, id: string, appId: string | null): void {
  s.sessions.upsertSession(SessionInfo.parse({ id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: `ext-${id}`, name: id, autoNamed: false, state: 'idle', createdAt: 1, appId }))
}

function use(s: Build, tag: string): void {
  if (s.projects.listProjects().length === 0) s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  session(s, `main-${tag}`, null)
  session(s, `made-${tag}`, 'notes')
  s.messages.appendMessages([{ sessionId: `made-${tag}`, seq: 1, role: 'user', kind: 'text', payload: { type: 'user_message', sessionId: `made-${tag}`, text: 'hello' }, ts: 1 }])
  for (const [i, end] of ['ok', 'error'].entries()) {
    const id = `${tag}-${end}`
    begin(s, id, 100 + i)
    s.appRuns.linkAppRunSession(id, `made-${tag}`)
    s.appRuns.endAppRun(id, { status: end, durationMs: 5, error: null, tokens: { input: 1, output: 2 }, agent: { request: 'do', answer: 'done', output: null } })
    keepOldRun(s, { runId: id, sessionId: `made-${tag}`, sessionName: 'made', appName: 'Notes', projectName: 'p1', tool: 'claude', keptAt: 200 + i })
    s.raw.prepare(`INSERT INTO app_run_subagent_messages (run_id, parent_call_id, seq, role, kind, payload, ts) VALUES (?, 'c', 1, 'assistant', 'text', '{}', 1)`).run(id)
    s.raw.prepare(`INSERT OR REPLACE INTO app_run_failures (run_id, project_id, app_id, args, result, created_at) VALUES (?, 'p1', 'notes', '{}', 'bad', ?)`).run(id, 100 + i)
  }
  s.settings.setAppSetting(`session_apps:made-${tag}`, '[]')
  s.settings.setAppSetting(`session_apps:made-${tag}`, `[{"appId":"${tag}"}]`)
  s.settings.setAppSetting(`session_app_names:made-${tag}`, `{"p1/notes":"app-${tag}"}`)
  s.settings.setAppSetting(`app_off:p1/${tag}`, '[]')
  s.settings.setAppSetting('apps.viewPorts', `{"assigned":{"${tag}":1}}`)
  s.grid.setGridView(
    [
      { kind: 'session', sessionId: `main-${tag}` },
      { kind: 'app', projectId: 'p1', appId: 'notes' },
      { kind: 'app', projectId: 'm1.p2', appId: 'board' },
    ],
    () => false,
    (p) => (p.appId === 'board' ? 'm1' : null),
  )
}

describe('store step 86: the mini app names beside the app names', () => {
  it('carries what a store already holds', () => {
    const file = storeFile()
    const before = open(85, file)
    use(before, 'old')
    close(before)

    const after = open(86, file)
    expect(counts(after)).toEqual([2, 2, 2, 2, 2])
    expect(all(after, `SELECT panel_key, miniapp_id, remote_miniapp_id, miniapp_machine FROM grid_layout ORDER BY position`)).toEqual([
      { panel_key: 'session:main-old', miniapp_id: null, remote_miniapp_id: null, miniapp_machine: null },
      { panel_key: 'app:p1/notes', miniapp_id: 'notes', remote_miniapp_id: null, miniapp_machine: null },
      { panel_key: 'app:m1.p2/board', miniapp_id: null, remote_miniapp_id: 'board', miniapp_machine: 'm1' },
    ])
    expect(after.settings.appSetting('session_miniapps:made-old')).toBe('[{"appId":"old"}]')
    expectInStep(after)
  })

  it('keeps both names equal through every write, and through what the previous build writes and deletes after going back', async () => {
    const file = storeFile()
    const first = open(86, file)
    use(first, 'new')
    expect(counts(first)).toEqual([2, 2, 2, 2, 2])
    expectInStep(first)
    close(first)

    const previous = open(85, file)
    expect(previous.migrationsRun).toBe(0)
    use(previous, 'back')
    expect(previous.keptRuns.purgeKeptRuns(['new-ok'])).toBe(1)
    await previous.trash.trashSession('made-new', { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false })
    expect(await previous.trash.purgeSession('made-new')).toBe(true)
    session(previous, 'made-back', 'board')
    close(previous)

    const again = open(86, file)
    expect(again.migrationsRun).toBe(0)
    expect(counts(again)).toEqual([4, 4, 3, 3, 3])
    expect(all(again, `SELECT request, answer FROM miniapp_runs WHERE id = 'new-ok'`)).toEqual([{ request: '', answer: null }])
    expect(all(again, `SELECT miniapp_id FROM sessions WHERE id = 'made-back'`)).toEqual([{ miniapp_id: 'board' }])
    expect(again.settings.appSetting('session_miniapps:made-new')).toBeNull()
    expectInStep(again)
    again.raw.exec(`DELETE FROM app_runs; DELETE FROM app_run_failures`)
    expect(counts(again)).toEqual([0, 0, 3, 3, 3])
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
    expectInStep(open(86, file))
  })
})
