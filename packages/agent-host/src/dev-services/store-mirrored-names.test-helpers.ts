import { afterEach, expect } from 'vitest'
import type Database from 'better-sqlite3'
import { SessionInfo } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'
import { MIRRORED_SETTING_KEYS } from './store/migrations/v86.js'
import { keepOldRun } from './store/kept-runs.test-helpers.js'

const FIRST_WRITING_NEW_NAMES = 87
const FIRST_WITHOUT_OUTPUTS_ASIDE = 94

let newest = Number.POSITIVE_INFINITY

const oldSql = (sql: string): string => sql.replace(/miniapp_(runs|run_|id|name|machine)/g, 'app_$1')

export class Build extends Store {
  plain: (sql: string) => Database.Statement<unknown[]> = () => {
    throw new Error('not open yet')
  }
  oldNames = false

  protected override migrationSteps(): MigrationStep[] {
    return super.migrationSteps().filter((s) => s.to <= newest)
  }

  get raw(): Database.Database {
    return this.db
  }

  writeOldNames(): void {
    const prepare = this.plain
    this.oldNames = true
    Object.assign(this.db, { prepare: (sql: string) => prepare(oldSql(sql)) })
  }

  takeOutputsAside(): void {
    for (const table of ['messages', 'subagent_messages']) {
      if (!this.raw.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = 'output'`).get(table)) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN output BLOB`)
    }
  }

  keyOf(key: string): string {
    const [old, name] = MIRRORED_SETTING_KEYS.find(([, to]) => key.startsWith(to)) ?? ['', '']
    return this.oldNames ? old + key.slice(name.length) : key
  }
}

const stores: Build[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) await removeTree(d)
})

export function open(version: number, file?: string): Build {
  newest = version
  try {
    const s = new Build(file)
    stores.push(s)
    s.plain = s.raw.prepare.bind(s.raw)
    if (version < FIRST_WRITING_NEW_NAMES) s.writeOldNames()
    if (version < FIRST_WITHOUT_OUTPUTS_ASIDE) s.takeOutputsAside()
    return s
  } finally {
    newest = Number.POSITIVE_INFINITY
  }
}

export function close(s: Build): void {
  stores.splice(stores.indexOf(s), 1)
  s.close()
}

export function storeFile(): string {
  const dir = tempRoot('cc-mirrored-names-')
  dirs.push(dir)
  return `${dir}/store.db`
}

export type Row = Record<string, unknown>
export const all = (s: Build, sql: string): Row[] => s.plain(sql).all() as Row[]
const renamed = (rows: Row[]): Row[] => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace('app_', 'miniapp_'), v])))

const TABLES = [
  ['runs', 'id'],
  ['run_failures', 'run_id'],
  ['run_records', 'run_id'],
  ['run_messages', 'run_id, seq'],
  ['run_subagent_messages', 'run_id, parent_call_id, seq'],
] as const

export function expectBothNamesEqual(s: Build): void {
  for (const [name, by] of TABLES) {
    expect(all(s, `SELECT * FROM miniapp_${name} ORDER BY ${by}`), name).toEqual(renamed(all(s, `SELECT * FROM app_${name} ORDER BY ${by}`)))
  }
  expect(all(s, `SELECT id FROM sessions WHERE miniapp_id IS NOT app_id`)).toEqual([])
  expect(all(s, `SELECT panel_key FROM grid_layout WHERE miniapp_id IS NOT app_id OR remote_miniapp_id IS NOT remote_app_id OR miniapp_machine IS NOT app_machine`)).toEqual([])
  for (const [old, name] of MIRRORED_SETTING_KEYS) {
    const under = (prefix: string) => all(s, `SELECT substr(key, ${prefix.length + 1}) AS rest, value FROM app_settings WHERE key GLOB '${prefix}*' ORDER BY key`)
    expect(under(name), name).toEqual(under(old))
  }
}

export const counts = (s: Build) => TABLES.map(([name]) => all(s, `SELECT count(*) AS n FROM miniapp_${name}`)[0]?.n)

export function setKey(s: Build, key: string, value: string): void {
  s.settings.setAppSetting(s.keyOf(key), value)
}

export function begin(s: Build, id: string, createdAt: number, projectId: string | null = 'p1'): void {
  s.appRuns.beginAppRun({
    id, projectId, appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'session', callerSessionId: 'main', parentRunId: null,
    status: 'running', durationMs: null, argsDigest: 'd', argsSummary: 'a', error: null, createdAt, sessionId: null,
  })
}

export function session(s: Build, id: string, appId: string | null): void {
  s.sessions.upsertSession(SessionInfo.parse({ id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: `ext-${id}`, name: id, autoNamed: false, state: 'idle', createdAt: 1, appId }))
}

export function setGrid(s: Build, panels: { projectId: string | null; appId: string; machine?: string }[]): void {
  s.grid.setGridView(
    panels.map((p) => ({ kind: 'app' as const, projectId: p.projectId, appId: p.appId })),
    () => false,
    (p) => panels.find((x) => x.projectId === p.projectId && x.appId === p.appId)?.machine ?? null,
  )
  if (s.oldNames) s.raw.exec(`UPDATE grid_layout SET panel_key = replace(panel_key, 'miniapp:', 'app:')`)
}

export function use(s: Build, tag: string): void {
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
    s.raw.prepare(`INSERT INTO miniapp_run_subagent_messages (run_id, parent_call_id, seq, role, kind, payload, ts) VALUES (?, 'c', 1, 'assistant', 'text', '{}', 1)`).run(id)
    for (const result of ['bad', 'worse']) s.appRuns.keepAppRunFailure({ runId: id, projectId: 'p1', appId: 'notes', args: '{}', result, createdAt: 100 + i }, 50)
  }
  setKey(s, `session_miniapps:made-${tag}`, '[]')
  setKey(s, `session_miniapps:made-${tag}`, `[{"appId":"${tag}"}]`)
  setKey(s, `session_miniapp_names:made-${tag}`, `{"p1/notes":"app-${tag}"}`)
  setKey(s, `miniapp_off:p1/${tag}`, '1')
  setKey(s, 'miniapps.viewPorts', `{"assigned":{"${tag}":1}}`)
  setGrid(s, [{ projectId: 'p1', appId: 'notes' }, { projectId: 'm1.p2', appId: 'board', machine: 'm1' }])
}

export async function removeUse(s: Build, tag: string): Promise<void> {
  await s.trash.trashSession(`made-${tag}`, { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false })
  expect(await s.trash.purgeSession(`made-${tag}`)).toBe(true)
  expect(s.keptRuns.purgeKeptRuns([`${tag}-ok`, `${tag}-error`])).toBe(2)
  s.raw.prepare(`DELETE FROM miniapp_runs WHERE id GLOB ?`).run(`${tag}-*`)
  s.raw.prepare(`DELETE FROM miniapp_run_failures WHERE run_id GLOB ?`).run(`${tag}-*`)
  s.settings.deleteAppSetting(s.keyOf(`miniapp_off:p1/${tag}`))
  setGrid(s, [{ projectId: 'm1.p2', appId: 'board', machine: 'm1' }])
}
