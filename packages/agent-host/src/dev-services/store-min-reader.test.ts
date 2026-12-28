import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Store, StoreTooNewError, storeTooNewMessage } from './store.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { TEST_HOST_ENV } from '../updates/updates.test-helpers.js'

const dirs: string[] = []
function storeFile(): string {
  const d = mkdtempSync(join(tmpdir(), 'cc-min-reader-'))
  dirs.push(d)
  return join(d, 'store.db')
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const KNOWN = new Store().latestKnownVersion
const FLOOR = 90

function currentStore(): string {
  const file = storeFile()
  const s = new Store(file)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  s.close()
  return file
}

function raw<T>(file: string, f: (db: Database.Database) => T): T {
  const db = new Database(file)
  try {
    return f(db)
  } finally {
    db.close()
  }
}
const setFloor = (db: Database.Database, v: number) =>
  db
    .prepare(
      `INSERT INTO app_settings (key, value) VALUES ('min_reader_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(String(v))
const floorOf = (db: Database.Database) =>
  (db.prepare(`SELECT value FROM app_settings WHERE key = 'min_reader_version'`).get() as { value: string } | undefined)
    ?.value
const hasTable = (db: Database.Database, name: string) =>
  db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined

describe('which builds can still read the store (#292)', () => {
  it('a store at the current version opens, runs nothing, and is readable from the last breaking step on', () => {
    const file = currentStore()
    const s = new Store(file)
    expect(s.migrationsRun).toBe(0)
    expect(s.schemaVersion).toBe(KNOWN)
    expect(s.minReaderVersion).toBe(FLOOR)
    expect(s.projects.listProjects().map((p) => p.id)).toEqual(['p1'])
    s.close()
  })

  it('a store a newer Centralu made unreadable to this host is refused, naming both versions, and left untouched', () => {
    const file = currentStore()
    raw(file, (db) => {
      db.pragma(`user_version = ${KNOWN + 3}`)
      setFloor(db, KNOWN + 2)
      db.exec(`DROP TABLE workspace`)
    })

    let err: unknown
    try {
      new Store(file).close()
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(StoreTooNewError)
    const message = (err as Error).message
    expect(message).toBe(storeTooNewMessage(KNOWN + 2, KNOWN, file))
    expect(message).toContain('This data was written by a newer Centralu.')
    expect(message).toContain(`It can be read from store version ${KNOWN + 2} on; this Centralu knows store versions up to ${KNOWN}.`)

    raw(file, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(KNOWN + 3)
      expect(floorOf(db)).toBe(String(KNOWN + 2))
      expect(hasTable(db, 'workspace')).toBe(false)
    })
  })

  it.each([
    ['one written by a newer Centralu', (file: string) => raw(file, (db) => {
      db.pragma(`user_version = ${KNOWN + 3}`)
      setFloor(db, KNOWN + 2)
    })],
    ['a file that is not a database', (file: string) => writeFileSync(file, 'this is not a database, and it is longer than a SQLite header'.repeat(4))],
  ])('a refused store, %s, lets go of its file, which can then be moved and deleted', (_label, spoil) => {
    const file = currentStore()
    spoil(file)

    expect(() => new Store(file).close()).toThrow()
    renameSync(file, `${file}.aside`)
    expect(existsSync(file)).toBe(false)
    rmSync(`${file}.aside`)
    expect(existsSync(`${file}.aside`)).toBe(false)
  })

  it.each([
    ['well below this host', 32],
    ['exactly this host', KNOWN],
  ])('a store newer than this host but readable from %s opens, and is not migrated', (_label, floor) => {
    const file = currentStore()
    raw(file, (db) => {
      db.pragma(`user_version = ${KNOWN + 2}`)
      setFloor(db, floor)
      db.exec(`ALTER TABLE sessions ADD COLUMN from_a_newer_build TEXT`)
    })

    const s = new Store(file)
    expect(s.migrationsRun).toBe(0)
    expect(s.schemaVersion).toBe(KNOWN + 2)
    expect(s.minReaderVersion).toBe(floor)
    expect(s.projects.listProjects().map((p) => p.id)).toEqual(['p1'])
    s.close()
  })

  it('applying a breaking step raises the record to that step', () => {
    const file = currentStore()
    raw(file, (db) => {
      db.exec(`ALTER TABLE projects ADD COLUMN default_model TEXT; ALTER TABLE projects ADD COLUMN default_effort TEXT`)
      db.pragma('user_version = 31')
      setFloor(db, 28)
    })

    const s = new Store(file)
    expect(s.migrationsRun).toBe(KNOWN - 31)
    expect(s.minReaderVersion).toBe(FLOOR)
    s.close()
    raw(file, (db) => expect(floorOf(db)).toBe(String(FLOOR)))
  })

  it('a breaking step that fails changes nothing, its record included, so older hosts can still open the store (#396)', () => {
    const file = currentStore()
    raw(file, (db) => {
      db.exec(`ALTER TABLE projects ADD COLUMN default_model TEXT; ALTER TABLE projects ADD COLUMN default_effort TEXT`)
      db.exec(`CREATE INDEX idx_blocks_v32 ON projects(default_model)`)
      db.pragma('user_version = 31')
      setFloor(db, 28)
    })

    expect(() => new Store(file)).toThrow()
    raw(file, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(31)
      expect(floorOf(db)).toBe('28')
      const cols = (db.pragma('table_info(projects)') as { name: string }[]).map((c) => c.name)
      expect(cols).toEqual(expect.arrayContaining(['default_model', 'default_effort']))
    })
  })

  it('a record that is not a version, on a store newer than this host, is refused naming the row, and left untouched', () => {
    const file = currentStore()
    raw(file, (db) => {
      db.pragma(`user_version = ${KNOWN + 2}`)
      db.prepare(`UPDATE app_settings SET value = 'v9' WHERE key = 'min_reader_version'`).run()
    })

    expect(() => new Store(file)).toThrow(StoreTooNewError)
    let message = ''
    try {
      new Store(file)
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain('This data was written by a newer Centralu')
    expect(message).toContain('app_settings.min_reader_version')
    expect(message).toContain(`Store: ${file}`)
    raw(file, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(KNOWN + 2)
      expect(floorOf(db)).toBe('v9')
    })
  })

  it('a record that is not a version, on a store this host knows, is worked out again and said on stderr', () => {
    const file = currentStore()
    raw(file, (db) => db.prepare(`UPDATE app_settings SET value = 'v9' WHERE key = 'min_reader_version'`).run())
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})

    const s = new Store(file)
    expect(s.minReaderVersion).toBe(FLOOR)
    s.close()
    raw(file, (db) => expect(floorOf(db)).toBe(String(FLOOR)))
    expect(said.mock.calls.map((c) => String(c[0])).join(' | ')).toMatch(/app_settings\.min_reader_version .*"v9"/)
  })

  it('a store from before the record gets it computed once from the steps it has already run', () => {
    const file = currentStore()
    raw(file, (db) => db.exec(`DELETE FROM app_settings WHERE key = 'min_reader_version'`))

    const s = new Store(file)
    expect(s.migrationsRun).toBe(0)
    expect(s.minReaderVersion).toBe(FLOOR)
    s.close()
    raw(file, (db) => expect(floorOf(db)).toBe(String(FLOOR)))
  })

  it('every step declares whether it breaks older readers; v13, v28, v32, v56, v69, v74, v75, v76, v78 and v91 do, and v3, v11, v21, v40 and v88 are heavy', () => {
    type Step = { to: number; breaksOlderReaders: boolean; heavy?: true; minReader?: number }
    const steps = (new Store() as unknown as { migrationSteps(): Step[] }).migrationSteps()
    expect(steps.map((s) => s.to)).toEqual(Array.from({ length: KNOWN - 1 }, (_, i) => i + 2))
    expect(steps.every((s) => typeof s.breaksOlderReaders === 'boolean')).toBe(true)
    expect(steps.filter((s) => s.breaksOlderReaders).map((s) => s.to)).toEqual([13, 28, 32, 56, 69, 74, 75, 76, 78, 91])
    expect(steps.filter((s) => s.minReader !== undefined).map((s) => [s.to, s.minReader])).toEqual([[69, 68], [74, 70], [75, 74], [76, 75], [78, 75], [91, 90]])
    expect(steps.filter((s) => s.heavy).map((s) => s.to)).toEqual([3, 11, 21, 40, 88])
  })

  it('a host given a store it cannot read says so on stdout and exits with 1', () => {
    const file = currentStore()
    raw(file, (db) => {
      db.pragma(`user_version = ${KNOWN + 1}`)
      setFloor(db, KNOWN + 1)
    })
    const root = fileURLToPath(new URL('../../../../', import.meta.url))
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'packages/agent-host/src/main.ts', '--db', file, '--port', '0'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, ...TEST_HOST_ENV, CC_DATA_DIR: join(file, '..') },
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('This data was written by a newer Centralu.')
    expect(r.stdout).toContain(`store version ${KNOWN + 1} on; this Centralu knows store versions up to ${KNOWN}`)
    expect(r.stdout).not.toContain('"ready":true')
  }, 60_000 * SLOW)
})
