import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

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

function v27Store(): string {
  const file = join(dir(), 'store.db')
  raw(file, (db) => db.exec(readFileSync(new URL('./store-fixtures/v27.sql', import.meta.url), 'utf8')))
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

type Step = { to: number; breaksOlderReaders: boolean; minReader?: number; heavy?: true }
const stepList = (): Step[] =>
  (new Store() as unknown as { migrationSteps(): Step[] })
    .migrationSteps()
    .map(({ to, breaksOlderReaders, minReader, heavy }) => ({ to, breaksOlderReaders, minReader, heavy }))

describe('the whole migration list, from v27 to the newest', () => {
  it('turns a v27 store into exactly the store the list always made of it', async () => {
    const file = v27Store()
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
  it('a start stopped part way leaves an empty file, and the next one makes the whole store, and says so once', () => {
    const file = join(dir(), 'store.db')
    stoppedAt(KNOWN)
    expect(() => new Store(file)).toThrow('stopped here')
    expect(raw(file, (db) => [db.pragma('user_version', { simple: true }), db.prepare(`SELECT count(*) AS n FROM sqlite_master`).get()])).toEqual([0, { n: 0 }])

    vi.restoreAllMocks()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = new Store(file)
    expect([s.schemaVersion, s.vacuumOwed]).toEqual([KNOWN, false])
    s.close()
    expect(said.mock.calls.map((c) => String(c[0]))).toEqual([`[store] migrated v0 → v${KNOWN} (${KNOWN - 26} steps, 0ms)`])

    const neverStopped = join(dir(), 'store.db')
    new Store(neverStopped).close()
    expect(dump(file)).toEqual(dump(neverStopped))
  })

  it('a store that has any table goes step by step: a stopped start keeps the steps before, and every row', () => {
    const file = v27Store()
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
