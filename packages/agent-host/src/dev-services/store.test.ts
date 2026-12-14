import { afterAll, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LEGACY_GRID_TABLE, type GridPanel, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from './store.js'

const LATEST_SCHEMA = new Store().latestKnownVersion

let template: string | null = null
afterAll(() => {
  if (template) rmSync(join(template, '..'), { recursive: true, force: true })
})
function newestStore(file: string): Store {
  if (!template) {
    template = join(mkdtempSync(join(tmpdir(), 'cc-store-template-')), 'store.db')
    new Store(template).close()
    if (existsSync(`${template}-wal`)) expect(statSync(`${template}-wal`).size).toBe(0)
  }
  copyFileSync(template, file)
  return new Store(file)
}

function seeded() {
  const s = new Store()
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  s.sessions.upsertSession({
    id: 's1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'New session',
    autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
    createdAt: Date.now(), waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    ...sessionLiveDefaults(),
  })
  return s
}

const sp = (sessionId: string): GridPanel => ({ kind: 'session', sessionId })

function gridSession(s: Store, id: string, projectId: string) {
  s.sessions.upsertSession({
    id, projectId, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
}

const KEEP_ALL = { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false }

function indexRowsOf(s: Store, sessionId: string): () => number {
  const db = (s as unknown as { db: Database.Database }).db
  const q = db.prepare(`SELECT COUNT(*) as n FROM messages_fts WHERE session_id = ?`)
  return () => (q.get(sessionId) as { n: number }).n
}

describe('v10 migration — allows a session with no project', () => {
  it('the sessions and messages of an old database (v9) survive the move intact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v10-'))
    const file = join(dir, 'store.db')

    const old = new Database(file)
    old.pragma('foreign_keys = ON')
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        tool TEXT NOT NULL, external_id TEXT, name TEXT NOT NULL,
        auto_named INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0, is_orchestrator INTEGER NOT NULL DEFAULT 0,
        last_read_seq INTEGER NOT NULL DEFAULT 0, waiting_since INTEGER, created_at INTEGER NOT NULL,
        touched_paths TEXT NOT NULL DEFAULT '[]', model TEXT, effort TEXT,
        permission_preset TEXT NOT NULL DEFAULT 'normal', imported_from TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
        ts INTEGER NOT NULL, PRIMARY KEY (session_id, seq));
    `)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','claude',NULL,0,1)`).run()
    for (const id of ['s1', 's2', 's3']) {
      old.prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at) VALUES (?,?,?,?,?)`)
        .run(id, 'p1', 'claude', 'name ' + id, 1)
      old.prepare(`INSERT INTO messages VALUES (?,?,?,?,?,?)`).run(id, 1, 'user', 'text', '{"text":"hello"}', 1)
    }
    old.pragma('user_version = 9')
    old.close()

    const store = new Store(file)
    expect(store.schemaVersion).toBe(LATEST_SCHEMA)
    expect(store.sessions.listSessions().map((x) => x.id).sort()).toEqual(['s1', 's2', 's3'])
    expect(store.sessions.listSessions().find((x) => x.id === 's2')?.name).toBe('name s2')
    expect(store.messages.loadMessages('s1').length).toBe(1)

    store.sessions.upsertSession({
      id: 'orc', projectId: null, kind: 'orchestrator', tool: 'claude', externalId: null, name: 'Assistant',
      autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt: 1, waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null,
      permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    })
    expect(store.sessions.listSessions().find((x) => x.id === 'orc')?.projectId).toBeNull()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('Store (dev sqlite)', () => {
  it('migrates all the way to the latest schema', () => {
    expect(new Store().schemaVersion).toBe(LATEST_SCHEMA)
  })

  it('a migration that has already run does not run again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-store-'))
    const file = join(dir, 'store.db')

    const first = new Store(file)
    expect(first.migrationsRun).toBeGreaterThan(0)
    expect(first.schemaVersion).toBe(LATEST_SCHEMA)
    first.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    first.close()

    const again = new Store(file)
    expect(again.migrationsRun).toBe(0)
    expect(again.schemaVersion).toBe(LATEST_SCHEMA)
    expect(again.projects.listProjects().map((p) => p.id)).toEqual(['p1'])
    again.close()

    rmSync(dir, { recursive: true, force: true })
  })

  it('registers and lists projects; a duplicate path is treated as an update', () => {
    const s = seeded()
    s.projects.addProject({ id: 'p1b', path: '/tmp/p1', name: 'Renamed' })
    const list = s.projects.listProjects()
    expect(list).toHaveLength(1)
    expect(list[0]!.name).toBe('Renamed')
  })

  it('session upsert and listing', () => {
    const s = seeded()
    const before = s.sessions.listSessions()[0]!
    expect(before.autoNamed).toBe(true)
    s.sessions.upsertSession({ ...before, name: 'auth refactor', autoNamed: false, state: 'working' })
    const after = s.sessions.listSessions()[0]!
    expect(after.name).toBe('auth refactor')
    expect(after.autoNamed).toBe(false)
    expect(after.state).toBe('working')
  })

  it('a tool switch is saved — it is still codex after restart', () => {
    const s = seeded()
    const before = s.sessions.listSessions()[0]!
    s.sessions.upsertSession({ ...before, tool: 'codex', externalId: null, importedFrom: null })
    const after = s.sessions.listSessions()[0]!
    expect(after.tool).toBe('codex')
    expect(after.externalId).toBeNull()
  })

  it('message append/load and seq incrementing', () => {
    const s = seeded()
    expect(s.messages.nextSeq('s1')).toBe(1)
    s.messages.appendMessages([
      { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: 'hello' }, ts: 1 },
      { sessionId: 's1', seq: 2, role: 'assistant', kind: 'text', payload: { text: 'yes' }, ts: 2 },
    ])
    expect(s.messages.nextSeq('s1')).toBe(3)
    const msgs = s.messages.loadMessages('s1')
    expect(msgs.map((m) => m.seq)).toEqual([1, 2])
    expect(msgs[0]!.payload).toEqual({ text: 'hello' })
    expect(s.sessions.listSessions()[0]!.lastSeq).toBe(2)
  })

  it('pagination: only what comes before beforeSeq', () => {
    const s = seeded()
    s.messages.appendMessages(
      Array.from({ length: 5 }, (_, i) => ({
        sessionId: 's1', seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { i }, ts: i,
      })),
    )
    expect(s.messages.loadMessages('s1', 2, 4).map((m) => m.seq)).toEqual([2, 3])
  })

  it('a role reads the latest row of that role before beforeSeq, and none when there is none (#2792)', () => {
    const s = seeded()
    const roles = ['assistant', 'user', 'assistant', 'user', 'assistant', 'assistant'] as const
    s.messages.appendMessages(
      roles.map((role, i) => ({ sessionId: 's1', seq: i + 1, role, kind: 'text' as const, payload: { i }, ts: i })),
    )
    expect(s.messages.loadMessages('s1', 1, 7, 'user').map((m) => m.seq)).toEqual([4])
    expect(s.messages.loadMessages('s1', 1, 4, 'user').map((m) => m.seq)).toEqual([2])
    expect(s.messages.loadMessages('s1', 1, 2, 'user')).toEqual([])
    expect(s.messages.loadMessages('s1', 1, 7).map((m) => m.seq)).toEqual([6])
  })

  it('the read position never moves backward', () => {
    const s = seeded()
    s.sessions.markRead('s1', 5)
    s.sessions.markRead('s1', 3)
    expect(s.sessions.listSessions()[0]!.lastReadSeq).toBe(5)
  })

  it('saves and lists approval rules', () => {
    const s = seeded()
    s.permissions.addApprovalRule({ scope: 'session', sessionId: 's1', matcher: 'npm test*', decision: 'allow' })
    const rules = s.permissions.listApprovalRules()
    expect(rules).toHaveLength(1)
    expect(rules[0]!.matcher).toBe('npm test*')
  })

  it('lists rules made in the same millisecond newest first too', () => {
    const s = seeded()
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    for (const matcher of ['git status', 'npm test*', 'ls']) s.permissions.addApprovalRule({ scope: 'project', projectId: 'p1', matcher, decision: 'allow' })
    now.mockRestore()
    expect(s.permissions.listApprovalRules().map((r) => r.matcher)).toEqual(['ls', 'npm test*', 'git status'])
  })
})

describe('migrations (E-0)', () => {
  it('opening a v1 database adds new columns and FTS, and existing messages become searchable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-migrate-'))
    const file = join(dir, 'old.db')

    const raw = new Database(file)
    raw.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, tool TEXT, external_id TEXT,
        name TEXT, auto_named INTEGER, state TEXT, archived INTEGER, last_read_seq INTEGER,
        waiting_since INTEGER, created_at INTEGER);
      CREATE TABLE messages (session_id TEXT, seq INTEGER, role TEXT, kind TEXT, payload TEXT, ts INTEGER,
        PRIMARY KEY (session_id, seq));
      INSERT INTO sessions VALUES ('s1','p1','claude',NULL,'Old session',1,'idle',0,0,NULL,0);
      INSERT INTO messages VALUES ('s1',1,'assistant','text','{"text":"승인을 기다립니다"}',0);
      PRAGMA user_version = 1;
    `)
    raw.close()

    const store = new Store(file)
    expect(store.schemaVersion).toBe(LATEST_SCHEMA)

    const hits = store.messages.searchMessages('승인')
    expect(hits.length).toBe(1)
    expect(hits[0]!.sessionId).toBe('s1')

    store.sessions.setTouchedPaths('s1', ['src/a.ts'])
    expect(store.sessions.getTouchedPaths('s1')).toEqual(['src/a.ts'])

    const migrated = store.sessions.listSessions().find((s) => s.id === 's1')
    expect(migrated).toMatchObject({ model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null })

    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('a search still matches a word with a Korean particle attached (trigram tokenizer)', () => {
    const s = seeded()
    s.messages.appendMessages([
      { sessionId: 's1', seq: 10, role: 'assistant', kind: 'text', payload: { text: '승인을 기다리는 중입니다' }, ts: 0 },
    ])
    expect(s.messages.searchMessages('승인').length).toBe(1)
    expect(s.messages.searchMessages('기다리').length).toBe(1)
    s.close()
  })

  it('rewriting the same message does not grow the index', () => {
    const s = seeded()
    const msg = {
      sessionId: 's1', seq: 10, role: 'assistant' as const, kind: 'text' as const,
      payload: { text: 'milky way gradient' }, ts: 0,
    }
    for (let i = 0; i < 5; i++) s.messages.appendMessages([msg])
    expect(s.messages.searchMessages('milky way').length).toBe(1)
    s.close()
  })

  it('rewriting the content makes the old content unsearchable', () => {
    const s = seeded()
    const at = { sessionId: 's1', seq: 11, role: 'assistant' as const, kind: 'text' as const, ts: 0 }
    s.messages.appendMessages([{ ...at, payload: { text: 'old content' } }])
    s.messages.appendMessages([{ ...at, payload: { text: 'new content' } }])
    expect(s.messages.searchMessages('old content').length).toBe(0)
    expect(s.messages.searchMessages('new content').length).toBe(1)
    s.close()
  })

  it('rewriting an indexed spot with no body leaves the batch intact and makes the old body unsearchable', () => {
    const s = seeded()
    const at = { sessionId: 's1', role: 'assistant' as const, kind: 'text' as const, ts: 0 }
    s.messages.appendMessages([{ ...at, seq: 1, payload: { text: 'hello world' } }])
    expect(s.messages.searchMessages('hello').length).toBe(1)
    s.messages.appendMessages([
      { ...at, seq: 2, role: 'user', payload: { text: 'newly arrived words' } },
      { ...at, seq: 1, payload: { type: 'tool' } },
    ])
    expect(s.messages.loadMessages('s1').map((m) => m.seq)).toEqual([1, 2])
    expect(s.messages.loadMessages('s1')[0]!.payload).toEqual({ type: 'tool' })
    expect(s.messages.searchMessages('hello').length).toBe(0)
    expect(s.messages.searchMessages('newly arrived').length).toBe(1)
    s.close()
  })

  it('purging a session lets the event loop go between chunks, and its messages and index rows leave together', async () => {
    const s = seeded()
    const n = 1000
    s.messages.appendMessages(
      Array.from({ length: n }, (_, i) => ({
        sessionId: 's1', seq: i + 1, role: 'user' as const, kind: 'text' as const,
        payload: { text: `test message ${i}` }, ts: i,
      })),
    )
    const fts = indexRowsOf(s, 's1')
    await s.trash.trashSession('s1', KEEP_ALL)
    s.messages.appendMessages(s.messages.loadMessages('s1', n))
    expect(fts()).toBe(n)
    const seen: { messages: number; hits: number }[] = []
    let deleting = true
    const look = () => {
      if (!deleting) return
      seen.push({ messages: s.messages.loadMessages('s1', n).length, hits: fts() })
      setImmediate(look)
    }
    setImmediate(look)
    await s.trash.purgeSession('s1', 100)
    deleting = false
    expect(seen.length).toBeGreaterThanOrEqual(5)
    for (const at of seen) expect(at.hits).toBe(at.messages)
    expect(seen.some((at) => at.messages > 0 && at.messages < n)).toBe(true)
    expect(s.sessions.listSessions().map((x) => x.id)).not.toContain('s1')
    expect(s.trash.listTrash()).toEqual([])
    expect(s.messages.loadMessages('s1')).toEqual([])
    expect(fts()).toBe(0)
    s.close()
  })

  it('returns the whole body — trimming it is left to the caller', () => {
    const s = seeded()
    const long = `${'앞'.repeat(300)}은하수${'뒤'.repeat(300)}`
    s.messages.appendMessages([
      { sessionId: 's1', seq: 12, role: 'assistant', kind: 'text', payload: { text: long }, ts: 0 },
    ])
    expect(s.messages.searchMessages('은하수')[0]!.body).toBe(long)
    s.close()
  })
})

describe('migration v5 — the original conversation an import inherited', () => {
  it('the imported_from column exists and round-trips', () => {
    const store = new Store()
    store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    const base = {
      id: 's-import', projectId: 'p1', kind: 'worker' as const, tool: 'claude' as const, externalId: 'ext-new',
      name: 'Imported conversation', autoNamed: true, state: 'idle' as const,
      lastReadSeq: 0, lastSeq: 0, createdAt: Date.now(), waitingSince: null, live: true,
      model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask' as const, importedFrom: 'ext-old', worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
      ...sessionLiveDefaults(),
    }
    store.sessions.upsertSession(base)
    const back = store.sessions.listSessions().find((s) => s.id === 's-import')!
    expect(back.importedFrom).toBe('ext-old')
    expect(back.externalId).toBe('ext-new')
  })
})

describe('migration v7 — reasoning effort', () => {
  const row = (over: Partial<SessionInfo>): SessionInfo => ({
    id: 's-x', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'Session',
    autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
    createdAt: Date.now(), waitingSince: null, live: true,
    model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    ...sessionLiveDefaults(),
    ...over,
  })

  it('the effort column exists and round-trips', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's-effort', effort: 'xhigh', model: 'fable' }))
    const back = store.sessions.listSessions().find((r) => r.id === 's-effort')
    expect(back?.effort).toBe('xhigh')
    expect(back?.model).toBe('fable')
    store.close()
  })

  it('a session with no effort chosen stays null — distinct from an empty string', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's-none' }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-none')?.effort).toBeNull()
    store.close()
  })
})

describe('migration v18 — response length', () => {
  const row = (over: Partial<SessionInfo>): SessionInfo => ({
    id: 's-x', projectId: 'p1', kind: 'worker', tool: 'codex', externalId: null, name: 'Session',
    autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
    createdAt: Date.now(), waitingSince: null, live: true,
    model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    ...sessionLiveDefaults(),
    ...over,
  })

  it('the verbosity column exists and round-trips', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's-verb', verbosity: 'low' }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-verb')?.verbosity).toBe('low')
    store.sessions.upsertSession(row({ id: 's-verb', verbosity: 'high' }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-verb')?.verbosity).toBe('high')
    store.close()
  })

  it('a session with none chosen is null — distinct from the tool default', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's-verb-none' }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-verb-none')?.verbosity).toBeNull()
    store.close()
  })

  it('the service_tier column exists and round-trips', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's-tier', serviceTier: 'priority' }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-tier')?.serviceTier).toBe('priority')
    store.sessions.upsertSession(row({ id: 's-tier', serviceTier: null }))
    expect(store.sessions.listSessions().find((r) => r.id === 's-tier')?.serviceTier).toBeNull()
    store.close()
  })
})

describe('migration v8 — sidebar order', () => {
  it('saves session order and reads it back in that order', () => {
    const s = seeded()
    for (const id of ['s2', 's3']) {
      s.sessions.upsertSession({
        id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id,
        autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
        createdAt: Date.now(), waitingSince: null, live: true,
        model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
        ...sessionLiveDefaults(),
      })
    }
    s.sessions.setSessionOrder(['s3', 's1', 's2'])
    expect(s.sessions.listSessions().map((x) => x.id)).toEqual(['s3', 's1', 's2'])
    s.close()
  })

  it('saving a session again does not disturb the order', () => {
    const s = seeded()
    s.sessions.setSessionOrder(['s1'])
    const before = s.sessions.listSessions()[0]!
    s.sessions.upsertSession({ ...before, name: 'renamed' })
    expect(s.sessions.listSessions().map((x) => x.name)).toEqual(['renamed'])
    s.close()
  })

  it('project order is saved too', () => {
    const s = seeded()
    s.projects.addProject({ id: 'p2', path: '/tmp/p2', name: 'p2' })
    s.projects.setProjectOrder(['p2', 'p1'])
    expect(s.projects.listProjects().map((p) => p.id)).toEqual(['p2', 'p1'])
    s.close()
  })
})

describe('migration v9 — the grid layout', () => {
  it('comes back in the order it was placed', () => {
    const s = seeded()
    for (const id of ['s2', 's3']) {
      s.sessions.upsertSession({
        id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id,
        autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
        createdAt: Date.now(), waitingSince: null, live: true,
        model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
        ...sessionLiveDefaults(),
      })
    }
    s.grid.setGridView([sp('s3'), sp('s1')])
    expect(s.grid.listGridView()).toEqual([sp('s3'), sp('s1')])
    s.close()
  })

  it('rewrites the whole thing — adding, removing and reordering all come through the same call', () => {
    const s = seeded()
    s.grid.setGridView([sp('s1')])
    s.grid.setGridView([])
    expect(s.grid.listGridView()).toEqual([])
    s.close()
  })

  it('the layout stays put even after resaving a session', () => {
    const s = seeded()
    s.grid.setGridView([sp('s1')])
    const before = s.sessions.listSessions()[0]!
    s.sessions.upsertSession({ ...before, name: 'renamed' })
    expect(s.grid.listGridView()).toEqual([sp('s1')])
    s.close()
  })

  it('deleting a session drops it from the layout too — it must not try to draw something that no longer exists', async () => {
    const s = seeded()
    s.grid.setGridView([sp('s1')])
    await s.trash.trashSession('s1', KEEP_ALL)
    expect(s.grid.listGridView()).toEqual([])
    s.close()
  })
})

describe('migration v42 — the grid holds apps as well as sessions', () => {
  const ap = (projectId: string | null, appId: string): GridPanel => ({ kind: 'app', projectId, appId })

  it('a v41 grid of session ids comes back as the same sessions, in the same order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v42-'))
    const file = join(dir, 'store.db')
    try {
      const fresh = newestStore(file)
      fresh.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
      for (const id of ['s1', 's2', 's3']) gridSession(fresh, id, 'p1')
      fresh.close()
      const raw = new Database(file)
      raw.exec(`
        DROP TABLE grid_layout;
        CREATE TABLE grid_panels (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, position INTEGER NOT NULL);
        INSERT INTO grid_panels (session_id, position) VALUES ('s3', 0), ('s1', 1), ('s2', 2);
      `)
      raw.pragma('foreign_keys = OFF')
      raw.exec(`INSERT INTO grid_panels (session_id, position) VALUES ('vanished', 3)`)
      raw.pragma('user_version = 41')
      raw.close()

      const s = new Store(file)
      expect(s.schemaVersion).toBe(LATEST_SCHEMA)
      expect(s.migrationsRun).toBe(LATEST_SCHEMA - 41)
      expect(s.grid.listGridView()).toEqual([sp('s3'), sp('s1'), sp('s2')])
      s.grid.setGridView([sp('s3'), ap('p1', 'slider'), sp('s1')])
      expect(s.grid.listGridView()).toEqual([sp('s3'), ap('p1', 'slider'), sp('s1')])
      s.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sessions, a project’s app and a user-folder app keep one order, and a panel named twice keeps its first place', () => {
    const s = seeded()
    s.grid.setGridView([ap(null, 'notes'), sp('s1'), ap('p1', 'slider'), ap('p1', 'slider'), ap(null, 'notes')])
    expect(s.grid.listGridView()).toEqual([ap(null, 'notes'), sp('s1'), ap('p1', 'slider')])
    s.close()
  })

  it('two projects’ apps with the same id are two panels', () => {
    const s = seeded()
    s.projects.addProject({ id: 'p2', path: '/tmp/p2', name: 'p2' })
    s.grid.setGridView([ap('p1', 'slider'), ap('p2', 'slider')])
    expect(s.grid.listGridView()).toEqual([ap('p1', 'slider'), ap('p2', 'slider')])
    s.close()
  })

  it('deleting a project takes its apps off the grid and leaves the rest where they were', () => {
    const s = seeded()
    s.projects.addProject({ id: 'p2', path: '/tmp/p2', name: 'p2' })
    s.grid.setGridView([ap('p2', 'slider'), sp('s1'), ap(null, 'notes'), ap('p1', 'slider')])
    s.trash.deleteProject('p2')
    expect(s.grid.listGridView()).toEqual([sp('s1'), ap(null, 'notes'), ap('p1', 'slider')])
    s.close()
  })
})

describe('migration v43 — an app panel keeps its span', () => {
  const ap = (projectId: string | null, appId: string, span?: { cols: number; rows: number }): GridPanel => ({
    kind: 'app',
    projectId,
    appId,
    ...(span ? { span } : {}),
  })

  it('a span round-trips with its placement, and a panel without one reads without one', () => {
    const s = seeded()
    s.grid.setGridView([ap('p1', 'board', { cols: 2, rows: 1 }), sp('s1'), ap(null, 'notes')])
    expect(s.grid.listGridView()).toEqual([ap('p1', 'board', { cols: 2, rows: 1 }), sp('s1'), ap(null, 'notes')])
    s.grid.setGridView([sp('s1'), ap('p1', 'board')])
    expect(s.grid.listGridView()).toEqual([sp('s1'), ap('p1', 'board')])
    s.close()
  })

  it('a v42 store keeps its grid, and a v42 host still rewrites the table, its rows reading as no span chosen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v43-'))
    const file = join(dir, 'store.db')
    try {
      const fresh = newestStore(file)
      fresh.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
      gridSession(fresh, 's1', 'p1')
      fresh.close()
      const raw = new Database(file)
      raw.exec(`
        DROP TABLE grid_layout;
        CREATE TABLE grid_layout (
          panel_key  TEXT PRIMARY KEY,
          kind       TEXT NOT NULL CHECK (kind IN ('session', 'app')),
          session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
          project_id TEXT,
          app_id     TEXT,
          position   INTEGER NOT NULL
        );
        INSERT INTO grid_layout (panel_key, kind, project_id, app_id, position) VALUES ('app:p1/board', 'app', 'p1', 'board', 0);
        INSERT INTO grid_layout (panel_key, kind, session_id, position) VALUES ('session:s1', 'session', 's1', 1);
      `)
      raw.pragma('user_version = 42')
      raw.close()

      const s = new Store(file)
      expect(s.schemaVersion).toBe(LATEST_SCHEMA)
      expect(s.grid.listGridView()).toEqual([ap('p1', 'board'), sp('s1')])
      s.grid.setGridView([ap('p1', 'board', { cols: 3, rows: 2 }), sp('s1')])
      expect(s.grid.listGridView()).toEqual([ap('p1', 'board', { cols: 3, rows: 2 }), sp('s1')])
      s.close()

      const older = new Database(file)
      older.transaction(() => {
        older.prepare(`DELETE FROM grid_layout`).run()
        older
          .prepare(
            `INSERT OR IGNORE INTO grid_layout (panel_key, kind, session_id, project_id, app_id, position) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run('app:p1/board', 'app', null, 'p1', 'board', 0)
      })()
      older.close()
      const again = new Store(file)
      expect(again.grid.listGridView()).toEqual([ap('p1', 'board')])
      again.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('half a span, or one outside the bounds, reads as none chosen', () => {
    const s = seeded()
    s.grid.setGridView([ap('p1', 'a'), ap('p1', 'b'), ap('p1', 'c')])
    const db = (s as unknown as { db: Database.Database }).db
    db.exec(`UPDATE grid_layout SET span_cols = 2 WHERE app_id = 'a'`)
    db.exec(`UPDATE grid_layout SET span_cols = 9, span_rows = 1 WHERE app_id = 'b'`)
    db.exec(`UPDATE grid_layout SET span_cols = 2, span_rows = 2 WHERE app_id = 'c'`)
    expect(s.grid.listGridView()).toEqual([ap('p1', 'a'), ap('p1', 'b'), ap('p1', 'c', { cols: 2, rows: 2 })])
    s.close()
  })
})

describe('the Assistant marker (kind)', () => {
  const mk = (s: Store, id: string, projectId: string | null, kind: 'worker' | 'orchestrator', createdAt = 1) =>
    s.sessions.upsertSession({
      id, projectId, kind, tool: 'claude', externalId: null, name: id,
      autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt, waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null,
      permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    })

  it('the Assistant is null when there is no marker', () => {
    expect(seeded().sessions.assistantId()).toBeNull()
  })

  it('kind round-trips through upsert — there is one write path', () => {
    const s = seeded()
    mk(s, 'orc', null, 'orchestrator')
    expect(s.sessions.assistantId()).toBe('orc')
    expect(s.sessions.listSessions().find((x) => x.id === 'orc')?.kind).toBe('assistant')
    mk(s, 'orc', null, 'worker')
    expect(s.sessions.assistantId()).toBeNull()
    s.close()
  })

  it('the newest Assistant answers while two stand, whichever was written first', () => {
    const s = seeded()
    mk(s, 'old', null, 'orchestrator', 10)
    mk(s, 'new', null, 'orchestrator', 20)
    expect(s.sessions.assistantId()).toBe('new')
    const t = seeded()
    mk(t, 'new', null, 'orchestrator', 20)
    mk(t, 'old', null, 'orchestrator', 10)
    expect(t.sessions.assistantId()).toBe('new')
    s.close()
    t.close()
  })

  it('v26: an old marker with a project is cleared, and the central marker survives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v26-'))
    const file = join(dir, 'store.db')

    const before = newestStore(file)
    before.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    mk(before, 'proj-orc', 'p1', 'orchestrator')
    mk(before, 'central', null, 'orchestrator')
    before.close()
    const raw = new Database(file)
    raw.exec(`UPDATE sessions SET is_orchestrator = is_assistant`)
    raw.pragma('user_version = 25')
    raw.close()

    const after = new Store(file)
    expect(after.schemaVersion).toBe(LATEST_SCHEMA)
    expect(after.sessions.listSessions().find((x) => x.id === 'proj-orc')?.kind).toBe('worker')
    expect(after.sessions.assistantId()).toBe('central')
    after.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('v13 migration — the old-named table becomes grid_panels', () => {
  it('a saved grid layout survives the move intact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v13-'))
    const file = join(dir, 'store.db')

    const old = new Database(file)
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        tool TEXT NOT NULL, external_id TEXT, name TEXT NOT NULL,
        auto_named INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0, last_read_seq INTEGER NOT NULL DEFAULT 0,
        waiting_since INTEGER, created_at INTEGER NOT NULL, touched_paths TEXT NOT NULL DEFAULT '[]',
        model TEXT, effort TEXT, permission_preset TEXT NOT NULL DEFAULT 'normal',
        imported_from TEXT, worktree_path TEXT, worktree_branch TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
        ts INTEGER NOT NULL, PRIMARY KEY (session_id, seq));
      CREATE TABLE control_center (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, -- legacy-name
        position INTEGER NOT NULL);
    `)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','claude',NULL,0,1)`).run()
    old.prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at) VALUES ('s1','p1','claude','Pinned session',1)`).run()
    old.prepare(`INSERT INTO ${LEGACY_GRID_TABLE} (session_id, position) VALUES ('s1', 0)`).run()
    old.pragma('user_version = 8')
    old.close()

    const store = new Store(file)

    expect(store.schemaVersion).toBe(LATEST_SCHEMA)
    expect(store.grid.listGridView()).toEqual([sp('s1')])
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('v14 migration — remembers the directory a session was created in', () => {
  const v13Db = (file: string) => {
    const old = new Database(file)
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        tool TEXT NOT NULL, external_id TEXT, name TEXT NOT NULL,
        auto_named INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0, is_orchestrator INTEGER NOT NULL DEFAULT 0,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        waiting_since INTEGER, created_at INTEGER NOT NULL, touched_paths TEXT NOT NULL DEFAULT '[]',
        model TEXT, effort TEXT, permission_preset TEXT NOT NULL DEFAULT 'normal',
        imported_from TEXT, worktree_path TEXT, worktree_branch TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
        ts INTEGER NOT NULL, PRIMARY KEY (session_id, seq));
      CREATE TABLE grid_panels (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        position INTEGER NOT NULL);
    `)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','claude',NULL,0,1)`).run()
    const add = old.prepare(
      `INSERT INTO sessions (id, project_id, tool, name, created_at, is_orchestrator, worktree_path, worktree_branch)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    add.run('plain', 'p1', 'claude', 'Project session', 1, 0, null, null)
    add.run('wt', 'p1', 'claude', 'Worktree session', 1, 0, '/tmp/wt/feature', 'feature')
    add.run('orc', null, 'claude', 'Assistant', 1, 1, null, null)
    old.pragma('user_version = 13')
    old.close()
  }

  it('project and worktree sessions are backfilled with their own path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v14-'))
    const file = join(dir, 'store.db')
    v13Db(file)

    const store = new Store(file)

    expect(store.schemaVersion).toBe(LATEST_SCHEMA)
    expect(store.sessions.sessionCwd('plain')).toBe('/tmp/p1')
    expect(store.sessions.sessionCwd('wt')).toBe('/tmp/wt/feature')
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('the Assistant stays NULL — the migration does not touch the home directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v14-orc-'))
    const file = join(dir, 'store.db')
    v13Db(file)

    const store = new Store(file)

    expect(store.sessions.sessionCwd('orc')).toBeNull()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reopening does not overwrite the recorded path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v14-again-'))
    const file = join(dir, 'store.db')
    v13Db(file)

    const first = new Store(file)
    first.sessions.setSessionCwd('plain', '/tmp/where-it-really-started')
    first.close()

    const second = new Store(file)
    expect(second.sessions.sessionCwd('plain')).toBe('/tmp/where-it-really-started')
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('v15 migration — remembers the shell commands a project registered', () => {
  it('the column exists on an old database (v14), and commands survive a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v15-'))
    const file = join(dir, 'store.db')

    const old = new Database(file)
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    `)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','claude',NULL,0,1)`).run()
    old.pragma('user_version = 14')
    old.close()

    const first = new Store(file)
    expect(first.schemaVersion).toBe(LATEST_SCHEMA)
    expect(first.projects.projectCommands('p1')).toEqual([])
    first.projects.setProjectCommands('p1', [{ command: 'pnpm test', label: 'Test' }, { command: 'pnpm e2e' }])
    first.close()

    const second = new Store(file)
    expect(second.projects.projectCommands('p1')).toEqual([
      { command: 'pnpm test', label: 'Test' },
      { command: 'pnpm e2e' },
    ])
    second.close()
    const raw2 = new Database(file)
    raw2.prepare(`UPDATE projects SET commands = ? WHERE id = 'p1'`).run('["pnpm dev","pnpm lint"]')
    raw2.close()
    const third = new Store(file)
    expect(third.projects.projectCommands('p1')).toEqual([{ command: 'pnpm dev' }, { command: 'pnpm lint' }])
    expect(third.projects.listProjects().map((p) => p.id)).toEqual(['p1'])
    third.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('the project list survives a corrupted value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v15-bad-'))
    const file = join(dir, 'store.db')

    const first = newestStore(file)
    first.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    first.close()

    const poke = new Database(file)
    poke.prepare(`UPDATE projects SET commands = ? WHERE id = 'p1'`).run('{ this is not json')
    poke.close()

    const second = new Store(file)
    expect(second.projects.projectCommands('p1')).toEqual([])
    expect(second.projects.listProjects().map((p) => p.name)).toEqual(['p1'])
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('v16 migration — the host settings survive a restart', () => {
  it('the table exists on an old database, and the value survives a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v16-'))
    const file = join(dir, 'store.db')

    const old = new Database(file)
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
      sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);`)
    old.pragma('user_version = 15')
    old.close()

    const first = new Store(file)
    expect(first.settings.appSetting('updates.auto')).toBeNull()
    first.settings.setAppSetting('updates.auto', 'false')
    first.close()

    const second = new Store(file)
    expect(second.settings.appSetting('updates.auto')).toBe('false')
    second.settings.setAppSetting('updates.auto', 'true')
    expect(second.settings.appSetting('updates.auto')).toBe('true')
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('updateAppSetting computes the next value from the stored one, and keeps the old value when that fails', () => {
    const s = new Store()
    s.settings.updateAppSetting('k', (cur) => {
      expect(cur).toBeNull()
      return 'a'
    })
    s.settings.updateAppSetting('k', (cur) => `${cur}b`)
    expect(s.settings.appSetting('k')).toBe('ab')
    expect(() =>
      s.settings.updateAppSetting('k', () => {
        throw new Error('nope')
      }),
    ).toThrow('nope')
    expect(s.settings.appSetting('k')).toBe('ab')
    s.close()
  })
})

describe('v17 migration — context usage survives a restart', () => {
  const v16Db = (file: string) => {
    const old = new Database(file)
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, commands TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        tool TEXT NOT NULL, external_id TEXT, name TEXT NOT NULL,
        auto_named INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0, is_orchestrator INTEGER NOT NULL DEFAULT 0,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        waiting_since INTEGER, created_at INTEGER NOT NULL, touched_paths TEXT NOT NULL DEFAULT '[]',
        model TEXT, effort TEXT, permission_preset TEXT NOT NULL DEFAULT 'normal',
        imported_from TEXT, worktree_path TEXT, worktree_branch TEXT, cwd TEXT,
        sidebar_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
        ts INTEGER NOT NULL, PRIMARY KEY (session_id, seq));
    `)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','claude',NULL,0,1,'[]')`).run()
    const add = old.prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at) VALUES (?,?,?,?,?)`)
    add.run('worked', 'p1', 'claude', 'Worked session', 1)
    add.run('fresh', 'p1', 'codex', 'Session that has not run yet', 1)
    old.pragma('user_version = 16')
    old.close()
  }

  const row = (over: Partial<SessionInfo>): SessionInfo => ({
    id: 'worked', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'Worked session',
    autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
    createdAt: 1, waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null,
    permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    ...sessionLiveDefaults(),
    ...over,
  })

  it('the column exists on an old database, and usage survives a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v17-'))
    const file = join(dir, 'store.db')
    v16Db(file)

    const first = new Store(file)
    expect(first.schemaVersion).toBe(LATEST_SCHEMA)
    expect(first.sessions.listSessions().find((s) => s.id === 'worked')!.context).toBeNull()
    first.sessions.upsertSession(row({ context: { used: 168_000, window: 200_000, exactness: 'exact' } }))
    first.close()

    const second = new Store(file)
    expect(second.sessions.listSessions().find((s) => s.id === 'worked')!.context).toEqual({
      used: 168_000, window: 200_000, exactness: 'exact',
    })
    expect(second.sessions.listSessions().find((s) => s.id === 'fresh')!.context).toBeNull()
    expect(second.sessions.listSessions().find((s) => s.id === 'fresh')!.tool).toBe('codex')
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('a later report overwrites an earlier one', () => {
    const store = seeded()
    store.sessions.upsertSession(row({ id: 's1', context: { used: 190_000, window: 200_000, exactness: 'exact' } }))
    store.sessions.upsertSession(row({ id: 's1', context: { used: 24_000, window: 200_000, exactness: 'exact' } }))
    expect(store.sessions.listSessions().find((s) => s.id === 's1')!.context!.used).toBe(24_000)
    store.close()
  })
})

describe('commit attribution (#50) — kept in our own database, not the repository', () => {
  it('records and looks up per project (the same hash: the last record wins)', () => {
    const s = new Store()
    s.sessions.recordCommit('p1', '4ce6fc7', 's-auth')
    s.sessions.recordCommit('p1', 'abc1234', 's-docs')
    s.sessions.recordCommit('p2', '4ce6fc7', 's-other')
    s.sessions.recordCommit('p1', '4ce6fc7', 's-auth2')
    const rows = s.sessions.commitSessions('p1')
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.sha === '4ce6fc7')?.sessionId).toBe('s-auth2')
    expect(s.sessions.commitSessions('p2')).toEqual([{ sha: '4ce6fc7', sessionId: 's-other' }])
    expect(s.sessions.commitSessions('p-none')).toEqual([])
  })
})

describe('WAL checkpoint', () => {
  it('checkpoint() truncates the -wal file to 0 bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-wal-'))
    const path = join(dir, 'store.db')
    const s = new Store(path)
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    s.sessions.upsertSession({
      id: 's1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'New session',
      autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt: Date.now(), waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
      ...sessionLiveDefaults(),
    })
    for (let i = 1; i <= 200; i++) {
      s.messages.appendMessages([{ sessionId: 's1', seq: i, role: 'user', kind: 'text', payload: { text: 'x'.repeat(2000) }, ts: i }])
    }
    expect(statSync(path + '-wal').size).toBeGreaterThan(0)
    s.checkpoint()
    expect(statSync(path + '-wal').size).toBe(0)
    s.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('loadMessages reads one row as one message (#77)', () => {
  const reply = (seq: number, text: string) =>
    ({ sessionId: 's1', seq, role: 'assistant' as const, kind: 'text' as const, payload: { type: 'message_delta', text }, ts: seq })
  const ask = (seq: number, text: string) =>
    ({ sessionId: 's1', seq, role: 'user' as const, kind: 'text' as const, payload: { text }, ts: seq })
  const texts = (msgs: StoredMessage[]) => msgs.map((m) => [m.seq, (m.payload as { text?: string }).text])

  it('neighboring assistant rows are two messages — neither replies nor reasoning are joined', () => {
    const s = seeded()
    s.messages.appendMessages([
      ask(1, 'run the review'),
      reply(2, 'One review is still running.'),
      reply(3, 'All six reviews are in.'),
      { sessionId: 's1', seq: 4, role: 'assistant', kind: 'reasoning', payload: { text: 'earlier thought' }, ts: 4 },
      { sessionId: 's1', seq: 5, role: 'assistant', kind: 'reasoning', payload: { text: 'later thought' }, ts: 5 },
    ])
    expect(texts(s.messages.loadMessages('s1'))).toEqual([
      [1, 'run the review'],
      [2, 'One review is still running.'],
      [3, 'All six reviews are in.'],
      [4, 'earlier thought'],
      [5, 'later thought'],
    ])
  })

  it('limit counts rows — reading onward by cursor never overlaps or joins neighboring replies', () => {
    const s = seeded()
    s.messages.appendMessages([ask(1, 'question1'), reply(2, 'answer1-a'), reply(3, 'answer1-b'), ask(4, 'question2'), reply(5, 'answer2-a'), reply(6, 'answer2-b')])
    const page = s.messages.loadMessages('s1', 2)
    expect(texts(page)).toEqual([[5, 'answer2-a'], [6, 'answer2-b']])
    const older = s.messages.loadMessages('s1', 2, page[0]!.seq)
    expect(texts(older)).toEqual([[3, 'answer1-b'], [4, 'question2']])
    expect(texts(s.messages.loadMessages('s1', 2, older[0]!.seq))).toEqual([[1, 'question1'], [2, 'answer1-a']])
  })

  it('loadMessagesFrom reads what comes after a spot, by the same rule', () => {
    const s = seeded()
    s.messages.appendMessages([ask(1, 'question'), reply(2, 'the answer that came first.'), reply(3, 'the later answer.'), ask(4, 'the next question')])
    const after = s.messages.loadMessagesFrom('s1', 1, 10)
    expect(texts(after)).toEqual([[2, 'the answer that came first.'], [3, 'the later answer.'], [4, 'the next question']])
  })

  it('upsertMessageNoIndex updates only the body and leaves the index untouched', () => {
    const s = seeded()
    s.messages.upsertMessageNoIndex({ sessionId: 's1', seq: 1, role: 'assistant', kind: 'text', payload: { text: 'a growing body' }, ts: 1 })
    expect((s.messages.loadMessages('s1')[0]!.payload as { text?: string }).text).toBe('a growing body')
    expect(s.messages.searchMessages('a growing body').length).toBe(0)
    s.messages.appendMessages([{ sessionId: 's1', seq: 1, role: 'assistant', kind: 'text', payload: { text: 'a growing body, done' }, ts: 2 }])
    expect(s.messages.searchMessages('a growing body').length).toBe(1)
  })
})

describe('v21 migration — merges delta rows into messages', () => {
  const oldDbWithDeltas = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v21-'))
    const file = join(dir, 'store.db')
    const s = newestStore(file)
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    s.sessions.upsertSession({
      id: 's1', projectId: 'p1', kind: 'worker', tool: 'codex', externalId: null, name: 'New session',
      autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt: Date.now(), waitingSince: null, live: true, model: null, effort: null, verbosity: null,
      serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
      ...sessionLiveDefaults(),
    })
    s.messages.appendMessages([
      { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: '맵 추출 어떻게 해?' }, ts: 1 },
      { sessionId: 's1', seq: 2, role: 'assistant', kind: 'text', payload: { type: 'message_delta', text: '한 ' }, ts: 2 },
      { sessionId: 's1', seq: 3, role: 'assistant', kind: 'text', payload: { type: 'message_delta', text: '번에 ' }, ts: 3 },
      { sessionId: 's1', seq: 4, role: 'assistant', kind: 'text', payload: { type: 'message_delta', text: '뽑게 됩니다.' }, ts: 4 },
      { sessionId: 's1', seq: 5, role: 'system', kind: 'tool_call', payload: { summary: { tool: 'Bash', title: 'ls' } }, ts: 5 },
      { sessionId: 's1', seq: 6, role: 'assistant', kind: 'text', payload: { type: 'message_delta', text: '결과는 ' }, ts: 6 },
      { sessionId: 's1', seq: 7, role: 'assistant', kind: 'text', payload: { type: 'message_delta', text: '이렇습니다' }, ts: 7 },
      { sessionId: 's1', seq: 8, role: 'assistant', kind: 'reasoning', payload: { text: '생각 ' }, ts: 8 },
      { sessionId: 's1', seq: 9, role: 'assistant', kind: 'reasoning', payload: { text: '조각' }, ts: 9 },
    ])
    s.sessions.markRead('s1', 3)
    const beforeRead = s.messages.loadMessages('s1', 50).map((m) => [m.kind, (m.payload as { text?: string }).text])
    s.close()
    return { file, beforeRead }
  }

  it('the row count drops, but the read result is identical to before the move', () => {
    const { file, beforeRead } = oldDbWithDeltas()
    const raw = new Database(file)
    raw.pragma('user_version = 20')
    const rawRows = (raw.prepare(`SELECT COUNT(*) as n FROM messages`).get() as { n: number }).n
    raw.close()

    const s = new Store(file)
    const rows = s.messages.loadMessages('s1', 50)
    const afterRead = rows.map((m) => [m.kind, (m.payload as { text?: string }).text])

    const joined = (read: (string | undefined)[][]) => read.map(([, t]) => t ?? '').join('')
    expect(joined(afterRead)).toBe(joined(beforeRead))
    expect(afterRead).toEqual([
      ['text', '맵 추출 어떻게 해?'],
      ['text', '한 번에 뽑게 됩니다.'],
      ['tool_call', undefined],
      ['text', '결과는 이렇습니다'],
      ['reasoning', '생각 조각'],
    ])
    const nowRows = s.messages.loadMessages('s1', 50).length
    expect(rawRows).toBe(9)
    expect(nowRows).toBe(5)
    s.close()
  })

  it('a text row whose payload is JSON that is no object is left as it is, and the rows around it still merge', () => {
    const { file } = oldDbWithDeltas()
    const raw = new Database(file)
    raw.pragma('user_version = 20')
    raw.prepare(`UPDATE messages SET payload = 'null' WHERE session_id = 's1' AND seq = 3`).run()
    raw.close()

    const s = new Store(file)
    const rows = s.messages.loadMessages('s1', 50)
    expect(rows.map((m) => m.seq)).toContain(3)
    expect(rows.find((m) => m.seq === 3)?.payload).toBeNull()
    s.close()
  })

  it('the seq of a merged spot is the first chunk\'s, so the read position never moves backward', () => {
    const { file } = oldDbWithDeltas()
    const raw = new Database(file)
    raw.pragma('user_version = 20')
    raw.close()

    const s = new Store(file)
    const merged = s.messages.loadMessages('s1', 50)
    expect(merged[1]!.seq).toBe(2)
    expect(s.sessions.listSessions()[0]!.lastReadSeq).toBe(3)
    s.close()
  })

  it('after merging, even a phrase that spanned a chunk boundary is searchable', () => {
    const { file } = oldDbWithDeltas()
    const raw = new Database(file)
    raw.pragma('user_version = 20')
    raw.close()

    const s = new Store(file)
    expect(s.messages.searchMessages('번에 뽑게').length).toBe(1)
    expect(s.messages.searchMessages('결과는 이렇습니다').length).toBe(1)
    s.close()
  })

  it('the timestamp of a merged row is the last chunk\'s — not the current time', () => {
    const { file } = oldDbWithDeltas()
    const raw = new Database(file)
    raw.pragma('user_version = 20')
    raw.close()

    const s = new Store(file)
    const ts = s.messages.loadMessages('s1', 50).map((m) => m.ts)
    expect(ts).toEqual([1, 4, 5, 7, 9])
    s.close()
  })
})

describe('v29 migration — narrows a trampled timestamp using its neighbor', () => {
  it('fixes only a ts later than a later row\'s, and leaves an intact ts untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v29-'))
    const file = join(dir, 'store.db')
    const s0 = newestStore(file)
    s0.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    s0.sessions.upsertSession({
      id: 's1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'Session',
      autoNamed: true, state: 'idle', lastReadSeq: 0, lastSeq: 0,
      createdAt: Date.now(), waitingSince: null, live: true, model: null, effort: null, verbosity: null,
      serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
      ...sessionLiveDefaults(),
    })
    s0.messages.appendMessages([
      { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: 'question' }, ts: 100 },
      { sessionId: 's1', seq: 2, role: 'assistant', kind: 'text', payload: { text: 'answer' }, ts: 999_999 },
      { sessionId: 's1', seq: 3, role: 'system', kind: 'tool_call', payload: {}, ts: 120 },
      { sessionId: 's1', seq: 4, role: 'assistant', kind: 'text', payload: { text: 'end' }, ts: 130 },
    ])
    s0.close()

    const raw = new Database(file)
    raw.pragma('user_version = 28')
    raw.close()

    const s = new Store(file)
    expect(s.messages.loadMessages('s1', 50).map((m) => m.ts)).toEqual([100, 120, 120, 130])
    s.close()
  })
})

describe('parent_session_id round-trip (#69)', () => {
  it('a parent link is saved and read back', () => {
    const s = seeded()
    const before = s.sessions.listSessions().find((x) => x.id === 's1')!
    expect(before.parentSessionId).toBeNull()

    s.sessions.upsertSession({ ...before, parentSessionId: 'mgr-1' })

    expect(s.sessions.listSessions().find((x) => x.id === 's1')?.parentSessionId).toBe('mgr-1')
  })
})

describe('worktree_setup round-trip (#69)', () => {
  it('saves, reads back, and an empty setup lies down as null', () => {
    const s = seeded()
    expect(s.projects.worktreeSetup('p1')).toBeNull()

    s.projects.setWorktreeSetup('p1', { command: 'pnpm install', copyFiles: ['.env.local'] })
    expect(s.projects.worktreeSetup('p1')).toEqual({ command: 'pnpm install', copyFiles: ['.env.local'] })

    s.projects.setWorktreeSetup('p1', { command: '', copyFiles: [] })
    expect(s.projects.worktreeSetup('p1')).toBeNull()
  })
})

describe('agent instructions an earlier build kept (#1161 item 2)', () => {
  it('go with the project', () => {
    const s = seeded()
    s.settings.setAppSetting('agent_instructions:p1', 'Use pwsh.')
    s.trash.deleteProject('p1')
    expect(s.settings.appSetting('agent_instructions:p1')).toBeNull()
  })
})

describe('worktree_manager round-trip (#76)', () => {
  it('saves, reads back, and clears', () => {
    const s = seeded()
    expect(s.projects.worktreeManager('p1')).toBeNull()

    s.projects.setWorktreeManager('p1', { sessionId: 'mgr-1', baseBranch: 'main' })
    expect(s.projects.worktreeManager('p1')).toEqual({ sessionId: 'mgr-1', baseBranch: 'main' })

    s.projects.setWorktreeManager('p1', { sessionId: 'mgr-1', baseBranch: 'develop' })
    expect(s.projects.worktreeManager('p1')?.baseBranch).toBe('develop')

    s.projects.setWorktreeManager('p1', null)
    expect(s.projects.worktreeManager('p1')).toBeNull()
  })

  it('one per project — there cannot be two, since there is only one column', () => {
    const s = seeded()
    s.projects.setWorktreeManager('p1', { sessionId: 'mgr-1', baseBranch: 'main' })
    s.projects.setWorktreeManager('p1', { sessionId: 'mgr-2', baseBranch: 'main' })
    expect(s.projects.worktreeManager('p1')?.sessionId).toBe('mgr-2')
  })
})

describe('v32 migration — the default model is per tool (#107)', () => {
  const v31Db = (file: string) => {
    const old = new Database(file)
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      default_tool TEXT NOT NULL DEFAULT 'claude', default_model TEXT, default_effort TEXT,
      sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, commands TEXT NOT NULL DEFAULT '[]');`)
    old.prepare(`INSERT INTO projects VALUES ('p1','/tmp/p1','p1','codex','opus[1m]','high',0,1,'[]')`).run()
    old.pragma('user_version = 31')
    old.close()
  }

  it('the old scalar belongs to no tool and disappears — a lost default costs one click, a wrong one costs a dead session', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v32-'))
    const file = join(dir, 'store.db')
    v31Db(file)

    const s = new Store(file)
    expect(s.projects.projectToolDefaults('p1')).toEqual({})
    const cols = (s as unknown as { db: Database.Database }).db
      .prepare(`PRAGMA table_info(projects)`)
      .all() as { name: string }[]
    expect(cols.map((c) => c.name)).not.toContain('default_model')
    expect(cols.map((c) => c.name)).not.toContain('default_effort')

    s.projects.setProjectToolDefaults('p1', 'codex', { model: 'gpt-5.6-terra', effort: 'high' })
    s.projects.setProjectToolDefaults('p1', 'claude', { model: 'opus', effort: null })
    s.close()

    const reopened = new Store(file)
    expect(reopened.projects.projectToolDefaults('p1')).toEqual({
      codex: { model: 'gpt-5.6-terra', effort: 'high' },
      claude: { model: 'opus', effort: null },
    })
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('addProject trust (#655)', () => {
  it('starts untrusted unless asked, and a second registration of the path keeps whatever trust the row has', () => {
    const s = new Store()
    s.projects.addProject({ id: 'a', path: '/tmp/a', name: 'a' })
    s.projects.addProject({ id: 'b', path: '/tmp/b', name: 'b', trusted: true })
    expect(s.projects.projectRoots().map((p) => [p.id, p.trusted])).toEqual([['a', false], ['b', true]])
    s.projects.addProject({ id: 'a2', path: '/tmp/a', name: 'a-renamed', trusted: true })
    s.projects.addProject({ id: 'b2', path: '/tmp/b', name: 'b-renamed' })
    expect(s.projects.projectRoots().map((p) => [p.id, p.trusted])).toEqual([['a', false], ['b', true]])
    expect(s.projects.listProjects().map((p) => p.name)).toEqual(['a-renamed', 'b-renamed'])
    s.close()
  })
})

describe('v33/v35 migration — the trust column, and only projects that existed at migration time are trusted', () => {
  const oldProjects = (file: string, version: number, cols = '', rows: string[] = ["('p1','/tmp/p1','p1',1)"]) => {
    const old = new Database(file)
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      default_tool TEXT NOT NULL DEFAULT 'claude', default_models TEXT,
      sidebar_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, commands TEXT NOT NULL DEFAULT '[]'${cols});`)
    for (const r of rows) old.prepare(`INSERT INTO projects (id, path, name, created_at) VALUES ${r}`).run()
    old.pragma(`user_version = ${version}`)
    old.close()
  }

  it('a v32 project gains the column and comes up trusted — turning trust off survives a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v33-'))
    const file = join(dir, 'store.db')
    oldProjects(file, 32)

    const s = new Store(file)
    expect(s.projects.projectRoots()).toEqual([{ id: 'p1', path: '/tmp/p1', trusted: true }])
    expect(s.projects.setProjectTrusted('p1', false)).toBe(true)
    expect(s.projects.setProjectTrusted('nope', true)).toBe(false)
    s.close()

    const reopened = new Store(file)
    expect(reopened.projects.projectRoots()).toEqual([{ id: 'p1', path: '/tmp/p1', trusted: false }])
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('a v34 project is trusted even if trust had been turned off, and a project registered after migration starts at no', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v35-'))
    const file = join(dir, 'store.db')
    oldProjects(file, 34, ', trusted INTEGER NOT NULL DEFAULT 0', ["('p1','/tmp/p1','p1',1)", "('p2','/tmp/p2','p2',2)"])

    const s = new Store(file)
    expect(s.schemaVersion).toBe(LATEST_SCHEMA)
    expect(s.projects.projectRoots().map((p) => [p.id, p.trusted])).toEqual([
      ['p1', true],
      ['p2', true],
    ])
    expect(s.projects.listProjects().map((p) => [p.id, p.trusted])).toEqual([
      ['p1', true],
      ['p2', true],
    ])
    s.projects.addProject({ id: 'p3', path: '/tmp/p3', name: 'p3' })
    s.projects.setProjectTrusted('p2', false)
    s.close()

    const reopened = new Store(file)
    expect(reopened.projects.projectRoots().map((p) => [p.id, p.trusted])).toEqual([
      ['p1', true],
      ['p2', false],
      ['p3', false],
    ])
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('a project registered on a new database starts out untrusted', () => {
    const s = new Store()
    s.projects.addProject({ id: 'p2', path: '/tmp/p2', name: 'p2' })
    expect(s.projects.projectRoots()).toEqual([{ id: 'p2', path: '/tmp/p2', trusted: false }])
    expect(s.projects.listProjects()[0]?.trusted).toBe(false)
  })
})

describe('the person\'s answers to an app\'s capability requests (M4 D-4)', () => {
  const allow = (capability: string, at: number) => ({ capability, text: `do ${capability}`, decision: 'allow' as const, stamp: 'stamp-1', decidedAt: at })

  it('one row per app and capability — answering again overwrites, forgetting deletes, and a user-folder app is also one row', () => {
    const s = new Store()
    s.permissions.putAppPermission('p1/notes', 'p1', allow('agent:claude', 1))
    s.permissions.putAppPermission('p1/notes', 'p1', { ...allow('agent:claude', 2), decision: 'deny' })
    s.permissions.putAppPermission('p1/notes', 'p1', allow('host:git.status', 3))
    s.permissions.putAppPermission('_user/timer', null, allow('agent:claude', 4))
    s.permissions.putAppPermission('_user/timer', null, allow('agent:claude', 5))
    expect(s.permissions.getAppPermission('p1/notes', 'agent:claude')).toEqual({ ...allow('agent:claude', 2), decision: 'deny' })
    expect(s.permissions.listAppPermissions('p1/notes').map((r) => r.capability)).toEqual(['host:git.status', 'agent:claude'])
    expect(s.permissions.listAppPermissions('_user/timer')).toEqual([allow('agent:claude', 5)])
    s.permissions.forgetAppPermission('p1/notes', 'host:git.status')
    expect(s.permissions.getAppPermission('p1/notes', 'host:git.status')).toBeNull()
  })

  it('deleting a project clears the answers for that project\'s apps too — a user-folder app\'s answer survives', () => {
    const s = new Store()
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    s.permissions.putAppPermission('p1/notes', 'p1', allow('agent:claude', 1))
    s.permissions.putAppPermission('_user/timer', null, allow('agent:claude', 2))
    s.trash.deleteProject('p1')
    expect(s.permissions.listAppPermissions('p1/notes')).toEqual([])
    expect(s.permissions.listAppPermissions('_user/timer')).toHaveLength(1)
  })
})

describe('the run log chain (M4 D-6)', () => {
  const t0 = 1_760_000_000_000
  let seq = 0
  const put = (s: Store, id: string, appId: string, parentRunId: string | null, over: Record<string, unknown> = {}) =>
    s.appRuns.beginAppRun({
      id, projectId: 'p1', appId, kind: 'tool', tool: 't', callerKind: parentRunId ? 'app' : 'view', callerSessionId: null, parentRunId,
      status: 'ok', durationMs: 1, argsDigest: 'x', argsSummary: '{}', error: null, createdAt: t0 + seq++, sessionId: null, ...over,
    })

  it('one app\'s log carries the chain beneath it — the limit counts roots, and in another app\'s log the called row is the root', () => {
    const s = new Store()
    put(s, 'a1', 'notes', null)
    put(s, 'a1-ask', 'notes', 'a1', { kind: 'broker', tool: 'run_agent', callerKind: 'app', sessionId: 's-9' })
    put(s, 'b1', 'helper', 'a1')
    put(s, 'b1-ask', 'helper', 'b1', { kind: 'broker', tool: 'run_agent', callerKind: 'app', sessionId: 's-10' })
    put(s, 'a2', 'notes', null)
    put(s, 'c1', 'other', null)
    put(s, 'lonely', 'notes', null, { kind: 'broker', tool: 'host_data', callerKind: 'app', status: 'rejected' })

    const ids = (appId: string, limit: number) => s.appRuns.listAppRuns('p1', appId, limit).map((r) => r.id)
    expect(ids('notes', 10)).toEqual(['lonely', 'a2', 'b1-ask', 'b1', 'a1-ask', 'a1'])
    expect(ids('notes', 2)).toEqual(['lonely', 'a2'])
    expect(ids('notes', 3)).toEqual(['lonely', 'a2', 'b1-ask', 'b1', 'a1-ask', 'a1'])
    expect(ids('helper', 10)).toEqual(['b1-ask', 'b1'])
    expect(s.appRuns.listAppRuns('p1', 'notes', 10).find((r) => r.id === 'b1-ask')).toMatchObject({ appId: 'helper', kind: 'broker', parentRunId: 'b1', sessionId: 's-10' })

    s.appRuns.linkAppRunSession('a1', 's-1')
    expect(s.appRuns.listAppRuns('p1', 'notes', 10).find((r) => r.id === 'a1')?.sessionId).toBe('s-1')
  })

  it('v36 records all come up as tool-call rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v37-'))
    const file = join(dir, 'store.db')
    const old = new Database(file)
    old.exec(`CREATE TABLE app_runs (
      id TEXT PRIMARY KEY, project_id TEXT, app_id TEXT NOT NULL, tool TEXT NOT NULL, caller_kind TEXT NOT NULL,
      caller_session_id TEXT, parent_run_id TEXT, status TEXT NOT NULL, duration_ms INTEGER, args_digest TEXT NOT NULL,
      args_summary TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE app_run_failures (run_id TEXT PRIMARY KEY, project_id TEXT, app_id TEXT NOT NULL, args TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL);`)
    old.prepare(`INSERT INTO app_runs VALUES ('r1', 'p1', 'notes', 'echo', 'view', NULL, NULL, 'ok', 3, 'd', '{}', NULL, 1)`).run()
    old.pragma('user_version = 36')
    old.close()

    const s = new Store(file)
    expect(s.schemaVersion).toBe(LATEST_SCHEMA)
    expect(s.appRuns.listAppRuns('p1', 'notes', 10)).toEqual([
      expect.objectContaining({ id: 'r1', kind: 'tool', sessionId: null, tool: 'echo', status: 'ok' }),
    ])
    s.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('how much of an app\'s requested agents were used (M4 D-5)', () => {
  const t0 = 1_760_000_000_000
  const row = (id: string, over: Record<string, unknown>) => ({
    id, projectId: 'p1', appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'app', callerSessionId: null, parentRunId: 'r0',
    status: 'running', durationMs: null, argsDigest: 'x', argsSummary: '{}', error: null, createdAt: t0, sessionId: null, ...over,
  })

  it('only counts run_agent rows a session stood up — duration and tokens are summed, and a run with no reported tokens is left out only of the token sum', () => {
    const s = new Store()
    s.appRuns.beginAppRun(row('old', { createdAt: t0 - 10_000, sessionId: 's0' }))
    s.appRuns.endAppRun('old', { status: 'ok', durationMs: 7_000, error: null, tokens: { input: 5_000, output: 500 } })
    s.appRuns.beginAppRun(row('a', { sessionId: 's1' }))
    s.appRuns.endAppRun('a', { status: 'ok', durationMs: 4_000, error: null, tokens: { input: 1_200, output: 80 } })
    s.appRuns.beginAppRun(row('b', { sessionId: 's2', createdAt: t0 + 1 }))
    s.appRuns.endAppRun('b', { status: 'cancelled', durationMs: 2_500, error: 'stopped', tokens: null })
    s.appRuns.beginAppRun(row('running', { sessionId: 's3', createdAt: t0 + 2 }))
    s.appRuns.beginAppRun(row('refused', { status: 'rejected', createdAt: t0 + 3 }))
    s.appRuns.beginAppRun(row('data', { tool: 'host_data', sessionId: null, createdAt: t0 + 4 }))
    s.appRuns.beginAppRun(row('other', { appId: 'other', sessionId: 's9', createdAt: t0 + 5 }))

    expect(s.appRuns.appAgentUse('p1', 'notes', t0)).toEqual({ runs: 3, durationMs: 6_500, tokens: { input: 1_200, output: 80 } })
    expect(s.appRuns.appAgentUse('p1', 'notes', t0 - 60_000)).toEqual({ runs: 4, durationMs: 13_500, tokens: { input: 6_200, output: 580 } })
    expect(s.appRuns.appAgentUse('p1', 'nobody', 0)).toEqual({ runs: 0, durationMs: 0, tokens: null })
    expect(s.appRuns.listAppRuns('p1', 'notes', 10).find((r) => r.id === 'a')?.tokens).toEqual({ input: 1_200, output: 80 })
    expect(s.appRuns.listAppRuns('p1', 'notes', 10).find((r) => r.id === 'b')?.tokens).toBeNull()
  })

  it('v37 records gain the token columns, and old rows are empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v38-'))
    const file = join(dir, 'store.db')
    const old = new Database(file)
    old.exec(`CREATE TABLE app_runs (
      id TEXT PRIMARY KEY, project_id TEXT, app_id TEXT NOT NULL, tool TEXT NOT NULL, caller_kind TEXT NOT NULL,
      caller_session_id TEXT, parent_run_id TEXT, status TEXT NOT NULL, duration_ms INTEGER, args_digest TEXT NOT NULL,
      args_summary TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'tool', session_id TEXT);
      CREATE TABLE app_run_failures (run_id TEXT PRIMARY KEY, project_id TEXT, app_id TEXT NOT NULL, args TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL);`)
    old.prepare(`INSERT INTO app_runs VALUES ('r1', 'p1', 'notes', 'run_agent', 'app', NULL, 'r0', 'ok', 3, 'd', '{}', NULL, 1, 'broker', 's1')`).run()
    old.pragma('user_version = 37')
    old.close()

    const s = new Store(file)
    expect(s.schemaVersion).toBe(LATEST_SCHEMA)
    expect(s.appRuns.listAppRuns('p1', 'notes', 10)).toEqual([expect.objectContaining({ id: 'r1', kind: 'broker', sessionId: 's1', tokens: null })])
    expect(s.appRuns.appAgentUse('p1', 'notes', 0)).toEqual({ runs: 1, durationMs: 3, tokens: null })
    s.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('the session archive (#204)', () => {
  const galaxy = (sessionId: string, n: number): StoredMessage[] =>
    Array.from({ length: n }, (_, i) => ({
      sessionId, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { text: `galaxy ${i}` }, ts: i,
    }))
  const session = (s: Store, id: string, projectId: string | null, over: Partial<SessionInfo> = {}) =>
    s.sessions.upsertSession({
      id, projectId, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
      lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
      verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
      parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...over,
    })

  it('an archived session leaves every listing and search at once, and keeps its messages', async () => {
    const s = seeded()
    s.messages.appendMessages(galaxy('s1', 5))
    s.permissions.addApprovalRule({ scope: 'session', projectId: 'p1', sessionId: 's1', matcher: 'Bash(ls)', decision: 'allow' })
    s.grid.setGridView([sp('s1')])
    session(s, 'orch', null, { kind: 'orchestrator' })
    expect(s.sessions.assistantId()).toBe('orch')

    expect(await s.trash.trashSession('s1', KEEP_ALL)).toBe(true)
    await s.trash.trashSession('orch', { ...KEEP_ALL, projectId: null })

    expect(s.sessions.listSessions()).toEqual([])
    expect(s.sessions.assistantId()).toBeNull()
    expect(s.grid.listGridView()).toEqual([])
    expect(s.messages.searchMessages('galaxy')).toEqual([])
    expect(s.messages.searchMessages('ga')).toEqual([])
    expect(s.permissions.listApprovalRules()).toEqual([])
    expect(indexRowsOf(s, 's1')()).toBe(0)
    expect(s.messages.loadMessages('s1', 10)).toHaveLength(5)
    expect(s.trash.listTrash().map((r) => [r.id, r.messages, r.record.projectId]).sort()).toEqual([
      ['orch', 0, null],
      ['s1', 5, 'p1'],
    ])
    expect(await s.trash.trashSession('s1', KEEP_ALL)).toBe(false)
    s.close()
  })

  it('no query in the store reads sessions without deciding about the session archive', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const parts = readdirSync(new URL('./store/', import.meta.url)).filter((f) => f.endsWith('.ts'))
    expect(parts).toContain('sessions.ts')
    const own = readFileSync(new URL('./store.ts', import.meta.url), 'utf8')
    const body = [
      own.slice(own.indexOf('get schemaVersion(): number')),
      ...parts.map((f) => readFileSync(new URL(`./store/${f}`, import.meta.url), 'utf8')),
    ].join('\n')
    const literals = [...body.matchAll(/`([^`]*)`/g)].map((m) => m[1]!)
    const reading = literals.filter((q) => /\b(FROM|JOIN)\s+sessions\b/i.test(q))
    expect(reading.length).toBeGreaterThan(10)
    const undecided = reading.filter(
      (q) => !/deleted_at/.test(q) && !/\bid = \?/.test(q) && !/\/\* includes the archive: /.test(q) && !/\$\{where\}/.test(q),
    )
    expect(undecided).toEqual([])
    const callers = [...body.matchAll(/this\.(?:sessions\.)?readSessions\(`([^`]*)`/g)].map((m) => m[1]!)
    expect(callers.length).toBeGreaterThanOrEqual(2)
    expect(callers.filter((w) => !/deleted_at/.test(w))).toEqual([])
  })

  it('moving to the session archive lets the event loop go between chunks, and search does not reach it', async () => {
    const s = seeded()
    const n = 1000
    s.messages.appendMessages(galaxy('s1', n))
    const seen: { messages: number; hits: number; listed: number }[] = []
    let busy = true
    const look = () => {
      if (!busy) return
      seen.push({
        messages: s.messages.loadMessages('s1', n).length,
        hits: s.messages.searchMessages('galaxy', n).length,
        listed: s.sessions.listSessions().length,
      })
      setImmediate(look)
    }
    setImmediate(look)
    await s.trash.trashSession('s1', KEEP_ALL, 100)
    busy = false
    expect(seen.length).toBeGreaterThanOrEqual(5)
    expect(seen.every((at) => at.hits === 0 && at.listed === 0 && at.messages === n)).toBe(true)
    expect(indexRowsOf(s, 's1')()).toBe(0)
    s.close()
  })

  it('purging takes only a session in the session archive, with every row that points at it and nothing else; its app runs stay unlinked (#378)', async () => {
    const s = seeded()
    session(s, 's2', 'p1')
    for (const id of ['s1', 's2']) {
      s.messages.appendMessages(galaxy(id, 3))
      s.permissions.addApprovalRule({ scope: 'session', projectId: 'p1', sessionId: id, matcher: 'Bash(ls)', decision: 'allow' })
      s.sessions.recordCommit('p1', `sha-${id}`, id)
      const run = { projectId: 'p1', appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'session', parentRunId: null,
        status: 'ok', durationMs: 1, argsDigest: 'x', argsSummary: '{}', error: null, createdAt: 1 }
      s.appRuns.beginAppRun({ ...run, id: `ran-${id}`, callerSessionId: null, sessionId: id })
      s.appRuns.beginAppRun({ ...run, id: `called-${id}`, callerSessionId: id, sessionId: null })
      s.appRuns.keepAppRunFailure({ runId: `called-${id}`, projectId: 'p1', appId: 'notes', args: '{}', result: null, createdAt: 1 }, 10)
      s.usage.addBuckets([{ hour: 3_600_000, sessionId: id, projectId: 'p1', tool: 'claude', model: '', machine: '', requests: 1, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, rebuilds: 0, rebuildTokens: 0, causes: {} }])
    }
    expect(await s.trash.purgeSession('s1')).toBe(false)
    expect(s.messages.loadMessages('s1', 10)).toHaveLength(3)

    await s.trash.trashSession('s1', KEEP_ALL)
    expect(await s.trash.purgeSession('s1')).toBe(true)

    const db = (s as unknown as { db: Database.Database }).db
    const count = (sql: string, id: string) => (db.prepare(sql).get(id) as { n: number }).n
    for (const [sql, left] of [
      [`SELECT COUNT(*) as n FROM sessions WHERE id = ?`, 0],
      [`SELECT COUNT(*) as n FROM messages WHERE session_id = ?`, 0],
      [`SELECT COUNT(*) as n FROM messages_fts WHERE session_id = ?`, 0],
      [`SELECT COUNT(*) as n FROM approval_rules WHERE session_id = ?`, 0],
      [`SELECT COUNT(*) as n FROM commit_sessions WHERE session_id = ?`, 0],
      [`SELECT COUNT(*) as n FROM app_runs WHERE ? IN (session_id, caller_session_id)`, 0],
      [`SELECT COUNT(*) as n FROM usage_buckets WHERE session_id = ?`, 0],
    ] as const) {
      expect([sql, count(sql, 's1')]).toEqual([sql, left])
      expect([sql, count(sql, 's2')]).not.toEqual([sql, 0])
    }
    const runs = s.appRuns.listAppRuns('p1', 'notes', 10)
    expect(runs.filter((r) => r.id.endsWith('-s1')).map((r) => [r.id, r.sessionId, r.callerSessionId, !!r.failure]).sort()).toEqual([
      ['called-s1', null, null, true],
      ['ran-s1', null, null, false],
    ])
    expect(s.trash.listTrash()).toEqual([])
    s.close()
  })

  it('deleting a project moves its sessions to the session archive and keeps the rows that point at them', async () => {
    const s = seeded()
    session(s, 's2', 'p1')
    s.messages.appendMessages(galaxy('s1', 3))
    s.messages.appendMessages(galaxy('s2', 2))
    await s.trash.trashSession('s2', KEEP_ALL)
    s.permissions.addApprovalRule({ scope: 'session', projectId: 'p1', sessionId: 's1', matcher: 'Bash(ls)', decision: 'allow' })
    s.permissions.addApprovalRule({ scope: 'project', projectId: 'p1', matcher: 'Bash(pwd)', decision: 'allow' })
    s.sessions.recordCommit('p1', 'sha-s1', 's1')
    s.sessions.recordCommit('p1', 'sha-gone', 'purged-long-ago')
    const run = { projectId: 'p1', appId: 'notes', kind: 'tool', tool: 't', callerKind: 'view', parentRunId: null,
      status: 'ok', durationMs: 1, argsDigest: 'x', argsSummary: '{}', error: null, createdAt: 1 }
    s.appRuns.beginAppRun({ ...run, id: 'of-s1', callerSessionId: 's1', sessionId: null })
    s.appRuns.beginAppRun({ ...run, id: 'of-view', callerSessionId: null, sessionId: null })

    s.trash.deleteProject('p1')

    expect(s.projects.listProjects()).toEqual([])
    expect(s.sessions.listSessions()).toEqual([])
    const trash = s.trash.listTrash()
    expect(trash.map((r) => [r.id, r.messages])).toEqual(expect.arrayContaining([['s1', 3], ['s2', 2]]))
    expect(trash.find((r) => r.id === 's1')?.record).toEqual(KEEP_ALL)
    expect(s.messages.searchMessages('galaxy')).toEqual([])
    const db = (s as unknown as { db: Database.Database }).db
    const rows = (sql: string) => db.prepare(sql).all()
    expect(rows(`SELECT sha FROM commit_sessions`)).toEqual([{ sha: 'sha-s1' }])
    expect(rows(`SELECT id FROM app_runs`)).toEqual([{ id: 'of-s1' }])
    expect(rows(`SELECT matcher FROM approval_rules`)).toEqual([{ matcher: 'Bash(ls)' }])
    s.close()
  })

  it('a store from before the session archive comes up with nothing in it, each step after v38 run once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v39-'))
    const file = join(dir, 'store.db')
    try {
      const fresh = newestStore(file)
      fresh.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
      fresh.close()
      const raw = new Database(file)
      raw.exec(`ALTER TABLE sessions DROP COLUMN deleted_at; ALTER TABLE sessions DROP COLUMN trash`)
      raw.pragma('user_version = 38')
      raw
        .prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at) VALUES ('old', 'p1', 'claude', 'old', 1)`)
        .run()
      raw.close()

      const s = new Store(file)
      expect(s.schemaVersion).toBe(LATEST_SCHEMA)
      expect(s.migrationsRun).toBe(LATEST_SCHEMA - 38)
      expect(s.sessions.listSessions().map((x) => x.id)).toEqual(['old'])
      expect(s.trash.listTrash()).toEqual([])
      s.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('migration v45 — a delegated session remembers who asked', () => {
  it('round-trips askedBy, and a session nobody asked for reads it as null', () => {
    const s = seeded()
    const [plain] = s.sessions.listSessions()
    expect(plain!.askedBy).toBeNull()
    s.sessions.upsertSession({ ...plain!, id: 's2', askedBy: 's1' })
    expect(s.sessions.listSessions().find((x) => x.id === 's2')!.askedBy).toBe('s1')
    s.close()
  })
})

describe('migration v48 — worktree sessions become their former manager\'s started agents', () => {
  it('sets askedBy from parentSessionId on worktree sessions only, and leaves an askedBy already set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-v48-'))
    const file = join(dir, 'store.db')
    try {
      const fresh = newestStore(file)
      fresh.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
      const base = { ...seeded().sessions.listSessions()[0]!, projectId: 'p1' }
      const wt = (branch: string) => ({ path: `/tmp/wt/${branch}`, branch, base: 'abc' })
      fresh.sessions.upsertSession({ ...base, id: 'mgr' })
      fresh.sessions.upsertSession({ ...base, id: 'kid', worktree: wt('a'), parentSessionId: 'mgr' })
      fresh.sessions.upsertSession({ ...base, id: 'asked', worktree: wt('b'), parentSessionId: 'mgr', askedBy: 'other' })
      fresh.sessions.upsertSession({ ...base, id: 'plain-child', parentSessionId: 'mgr' })
      fresh.sessions.upsertSession({ ...base, id: 'lone', worktree: wt('c') })
      fresh.close()
      const raw = new Database(file)
      raw.exec(`UPDATE sessions SET asked_by_session_id = NULL WHERE id = 'kid'`)
      raw.pragma('user_version = 47')
      raw.close()

      const s = new Store(file)
      expect(s.schemaVersion).toBe(LATEST_SCHEMA)
      const by = Object.fromEntries(s.sessions.listSessions().map((x) => [x.id, x.askedBy ?? null]))
      expect(by).toEqual({ mgr: null, kid: 'mgr', asked: 'other', 'plain-child': null, lone: null })
      expect(s.sessions.listSessions().find((x) => x.id === 'kid')!.parentSessionId).toBe('mgr')
      s.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
