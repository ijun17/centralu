import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

const SCHEMA = new URL('../../../protocol/src/schema/schema.sql', import.meta.url)
const dirs: string[] = []
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cc-store-migrations-'))
  dirs.push(d)
  return d
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-02T03:04:05Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function v1Store(): string {
  const file = join(dir(), 'store.db')
  const db = new Database(file)
  db.exec(`
    CREATE TABLE projects (
      id            TEXT PRIMARY KEY,
      path          TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      default_tool  TEXT NOT NULL DEFAULT 'claude',
      default_model TEXT,
      sidebar_order INTEGER NOT NULL DEFAULT 0,
      created_at    INTEGER NOT NULL
    );
    CREATE TABLE sessions (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      tool          TEXT NOT NULL,
      external_id   TEXT,
      name          TEXT NOT NULL,
      auto_named    INTEGER NOT NULL DEFAULT 1,
      state         TEXT NOT NULL DEFAULT 'idle',
      archived      INTEGER NOT NULL DEFAULT 0,
      is_orchestrator INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      waiting_since INTEGER,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX idx_sessions_project ON sessions(project_id, archived);
    CREATE TABLE messages (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq        INTEGER NOT NULL,
      role       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      payload    TEXT NOT NULL,
      ts         INTEGER NOT NULL,
      PRIMARY KEY (session_id, seq)
    );
    CREATE TABLE approval_rules (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      scope      TEXT NOT NULL,
      project_id TEXT,
      session_id TEXT,
      matcher    TEXT NOT NULL,
      decision   TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE usage_facts (
      date       TEXT NOT NULL,
      tool       TEXT NOT NULL,
      model      TEXT NOT NULL,
      project_id TEXT,
      input_tokens  INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_tokens  INTEGER NOT NULL DEFAULT 0,
      cost_est   REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (date, tool, model, project_id)
    );
    CREATE TABLE workspace (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      layout     TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    PRAGMA user_version = 1;
  `)
  db.exec(`
    INSERT INTO projects (id, path, name, default_model, sidebar_order, created_at) VALUES
      ('p1', '/work/p1', 'one', 'opus', 1, 100), ('p2', '/work/p2', 'two', NULL, 0, 200);
    INSERT INTO sessions (id, project_id, tool, external_id, name, auto_named, state, archived, is_orchestrator, last_read_seq, created_at) VALUES
      ('s1', 'p1', 'claude', 'ext-1', 'first', 1, 'idle', 0, 0, 2, 300),
      ('s2', 'p1', 'codex', NULL, 'archived one', 0, 'idle', 1, 0, 0, 400),
      ('orc', 'p2', 'claude', NULL, 'orchestrator', 0, 'idle', 0, 1, 0, 500);
    INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES
      ('s1', 1, 'user', 'text', '{"text":"hello there"}', 1),
      ('s1', 2, 'assistant', 'text', '{"text":"one "}', 2),
      ('s1', 3, 'assistant', 'text', '{"text":"token "}', 3),
      ('s1', 4, 'assistant', 'text', '{"text":"per row"}', 4),
      ('s1', 5, 'assistant', 'reasoning', '{"text":"thinking "}', 5),
      ('s1', 6, 'assistant', 'reasoning', '{"text":"hard"}', 6),
      ('s1', 7, 'assistant', 'tool_call', '{"id":"t1","name":"Bash","input":{"command":"ls"}}', 7),
      ('s1', 8, 'user', 'text', '{"text":"승인을 기다립니다"}', 8),
      ('s2', 1, 'user', 'text', '{"text":"archived words"}', 9);
    INSERT INTO approval_rules (scope, project_id, session_id, matcher, decision, created_at) VALUES
      ('project', 'p1', NULL, 'Bash(ls)', 'allow', 10), ('session', NULL, 's1', 'Bash(rm *)', 'deny', 11);
    INSERT INTO usage_facts (date, tool, model, project_id, input_tokens, output_tokens) VALUES ('2026-01-01', 'claude', 'opus', 'p1', 5, 6);
    INSERT INTO workspace (id, layout, updated_at) VALUES (1, '{"panes":[]}', 12);
  `)
  db.close()
  return file
}

type Row = Record<string, unknown>

function dump(file: string): unknown {
  const db = new Database(file, { readonly: true })
  try {
    const master = db
      .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`)
      .all() as { type: string; name: string; tbl_name: string; sql: string | null }[]
    const tables: Record<string, { columns: string[]; rows: Row[] }> = {}
    for (const t of master.filter((m) => m.type === 'table' && !m.name.startsWith('sqlite_') && !/^messages_fts_/.test(m.name))) {
      const info = db.pragma(`table_info("${t.name}")`) as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[]
      const columns = info.map((c) => `${c.name} ${c.type} notnull=${c.notnull} default=${String(c.dflt_value)} pk=${c.pk}`)
      const virtual = /^CREATE VIRTUAL TABLE/i.test(t.sql ?? '')
      const order = virtual ? 'rowid' : info.map((c) => `"${c.name}"`).join(', ')
      const rows = db.prepare(`SELECT ${virtual ? 'rowid AS _rowid, ' : ''}* FROM "${t.name}" ORDER BY ${order}`).all() as Row[]
      tables[t.name] = { columns, rows: rows.map((r) => JSON.parse(JSON.stringify(r)) as Row) }
    }
    return {
      userVersion: db.pragma('user_version', { simple: true }),
      master,
      indexes: master
        .filter((m) => m.type === 'index' && m.sql)
        .map((m) => ({ name: m.name, list: db.pragma(`index_info("${m.name}")`) })),
      foreignKeys: Object.fromEntries(
        master.filter((m) => m.type === 'table' && !m.name.startsWith('sqlite_')).map((m) => [m.name, db.pragma(`foreign_key_list("${m.name}")`)]),
      ),
      tables,
    }
  } finally {
    db.close()
  }
}

type Step = { to: number; breaksOlderReaders: boolean; minReader?: number; heavy?: true; ownTransaction?: true }
const stepList = (): Step[] =>
  (new Store() as unknown as { migrationSteps(): Step[] })
    .migrationSteps()
    .map(({ to, breaksOlderReaders, minReader, heavy, ownTransaction }) => ({ to, breaksOlderReaders, minReader, heavy, ownTransaction }))

describe('the whole migration list, from v27 to the newest', () => {
  it('turns a v27 store into exactly the store the list always made of it', async () => {
    const file = join(dir(), 'store.db')
    raw(file, (db) => db.exec(readFileSync(new URL('./store-fixtures/v27.sql', import.meta.url), 'utf8')))
    const store = new Store(file)
    const ran = store.migrationsRun
    const version = store.schemaVersion
    store.close()
    expect(ran).toBe(version - 27)

    await expect(JSON.stringify({ steps: stepList(), version, ran, store: dump(file) }, null, 1) + '\n').toMatchFileSnapshot(
      './store-migrations.golden.json',
    )
  })
})

describe('a new store (#2812)', () => {
  it('is exactly the store steps 2 to the newest made one by one: every object in its order and page, every row', async () => {
    const file = join(dir(), 'store.db')
    new Store(file).close()
    const lines = raw(file, (db) => {
      const objects = db.prepare(`SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master ORDER BY rowid`).all() as { type: string; name: string }[]
      const rows = objects.filter((o) => o.type === 'table').flatMap((t) => (db.prepare(`SELECT * FROM "${t.name}"`).all() as Row[]).map((row) => ({ in: t.name, row })))
      return [db.pragma('user_version'), ...objects, ...rows].map((x) => JSON.stringify(x)).join(',\n')
    })
    await expect(`[\n${lines}\n]\n`).toMatchFileSnapshot('./store-new.golden.json')
  })
})

const KNOWN = new Store().latestKnownVersion

function stoppedAt(to: number): void {
  const proto = Store.prototype as unknown as { migrationSteps: () => MigrationStep[] }
  const real = proto.migrationSteps
  const run = () => {
    throw new Error('stopped here')
  }
  vi.spyOn(proto, 'migrationSteps').mockImplementation(function (this: unknown) {
    return real.call(this).map((step) => (step.to === to ? { ...step, run } : step))
  })
}

describe('a new store is made in one commit (#3410)', () => {
  it('a start stopped part way leaves an empty file, and the next one makes the store its steps make one by one, and says so once', () => {
    const file = join(dir(), 'store.db')
    stoppedAt(KNOWN)
    expect(() => new Store(file)).toThrow('stopped here')
    expect(raw(file, (db) => [db.pragma('user_version', { simple: true }), db.prepare(`SELECT count(*) AS n FROM sqlite_master`).get()])).toEqual([0, { n: 0 }])

    vi.restoreAllMocks()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = new Store(file)
    expect([s.schemaVersion, s.vacuumOwed]).toEqual([KNOWN, false])
    s.close()
    expect(said.mock.calls.map((c) => String(c[0]))).toEqual([`[store] migrated v0 → v${KNOWN} (${KNOWN - 1} steps, 0ms)`])

    const begun = join(dir(), 'store.db')
    raw(begun, (db) => db.exec(readFileSync(SCHEMA, 'utf8')))
    new Store(begun).close()
    expect(dump(file)).toEqual(dump(begun))
  })

  it('a store that has any table goes step by step, whatever version it names: a stopped start keeps the steps before, and every row', () => {
    const file = v1Store()
    raw(file, (db) => db.exec(`PRAGMA user_version = 0; PRAGMA foreign_keys = OFF; DROP TABLE projects`))
    stoppedAt(KNOWN)
    expect(() => new Store(file)).toThrow('stopped here')
    expect(raw(file, (db) => [db.pragma('user_version', { simple: true }), db.prepare(`SELECT DISTINCT session_id AS id FROM messages ORDER BY id`).all()])).toEqual([KNOWN - 1, [{ id: 's1' }, { id: 's2' }]])
  })
})

function currentStore(skipped: number[] = []): string {
  const file = join(dir(), 'store.db')
  const proto = Store.prototype as unknown as { migrationSteps: () => MigrationStep[] }
  const real = proto.migrationSteps
  const spy = vi.spyOn(proto, 'migrationSteps').mockImplementation(function (this: unknown) {
    return real.call(this).map((step) => (skipped.includes(step.to) ? { ...step, run: () => {} } : step))
  })
  try {
    const s = new Store(file)
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    s.close()
  } finally {
    spy.mockRestore()
  }
  return file
}
const hasTable = (file: string, name: string) =>
  raw(file, (db) => db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined)

function raw<T>(file: string, f: (db: Database.Database) => T): T {
  const db = new Database(file)
  try {
    return f(db)
  } finally {
    db.close()
  }
}
const setting = (file: string, key: string) =>
  raw(file, (db) => (db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as { value: string } | undefined)?.value)

function leftBySwap(file: string, list: string, minReader = 28): void {
  raw(file, (db) => {
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('deferred_migrations', ?)`).run(list)
    db.prepare(`UPDATE app_settings SET value = ? WHERE key = 'min_reader_version'`).run(String(minReader))
  })
}

describe('steps an earlier host swap left for later (#280 step 3, #1895)', () => {
  it('run at the next open, after the later steps, and the list goes', () => {
    const file = currentStore([40, 56])
    raw(file, (db) => db.exec(`CREATE TABLE usage_facts (id INTEGER PRIMARY KEY)`))
    leftBySwap(file, '[40,56]')

    const s = new Store(file)
    expect(s.migrationsRun).toBe(2)
    expect(hasTable(file, 'usage_facts')).toBe(false)
    expect(s.schemaVersion).toBe(KNOWN)
    expect(s.projects.listProjects().map((p) => p.id)).toEqual(['p1'])
    s.close()
    expect(setting(file, 'deferred_migrations')).toBeUndefined()
    const next = new Store(file)
    expect(next.migrationsRun).toBe(0)
    next.close()
  })

  it('a breaking step among them raises min_reader_version when it runs, not before', () => {
    const file = currentStore([56])
    leftBySwap(file, '[56]')
    const before = raw(file, (db) => db.prepare(`SELECT value FROM app_settings WHERE key = 'min_reader_version'`).get()) as { value: string }
    expect(before.value).toBe('28')

    const s = new Store(file)
    expect(s.minReaderVersion).toBe(56)
    s.close()
  })

  it('each is crossed off in its own commit: an open stopped part way still owes the rest, and the next open runs it', () => {
    const file = currentStore([40, 56])
    leftBySwap(file, '[40,56]')
    stoppedAt(56)

    expect(() => new Store(file)).toThrow('stopped here')
    expect(setting(file, 'deferred_migrations')).toBe('[56]')

    vi.restoreAllMocks()
    const next = new Store(file)
    expect(next.migrationsRun).toBe(1)
    expect(next.minReaderVersion).toBe(56)
    next.close()
  })

  it('a list that does not read is said on stderr, naming the row', () => {
    const file = currentStore()
    leftBySwap(file, '[40,5')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})

    new Store(file).close()
    expect(said.mock.calls.map((c) => String(c[0])).join(' | ')).toMatch(/app_settings\.deferred_migrations .*"\[40,5"/)
  })

  it('an ordinary open runs every pending step at once, heavy ones included, and leaves no list', () => {
    const file = currentStore()
    raw(file, (db) => db.pragma('user_version = 38'))
    const s = new Store(file)
    expect(s.migrationsRun).toBe(KNOWN - 38)
    s.close()
    expect(setting(file, 'deferred_migrations')).toBeUndefined()
  })
})

describe('an open that migrates says so on stderr, so a long one does not look frozen', () => {
  const migratedLines = (said: { mock: { calls: unknown[][] } }) => said.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[store] migrated'))

  it('names the version it came from, the one it reached, the steps it ran and how long they took', () => {
    const file = currentStore()
    raw(file, (db) => db.pragma('user_version = 38'))
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})

    new Store(file).close()
    expect(migratedLines(said)).toEqual([`[store] migrated v38 → v${KNOWN} (${KNOWN - 38} steps, 0ms)`])
  })

  it('names the steps a host swap left for later among them', () => {
    const file = currentStore([40, 56])
    leftBySwap(file, '[40,56]')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})

    new Store(file).close()
    expect(migratedLines(said)).toEqual([`[store] migrated v${KNOWN} → v${KNOWN} (2 steps, v40 v56 left by a swap, 0ms)`])
  })
})
