import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inInbox, sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from './store.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function olderStore(version: number): string {
  const d = mkdtempSync(join(tmpdir(), 'cc-store-older-'))
  dirs.push(d)
  const file = join(d, 'store.db')
  const db = new Database(file)
  const sql = readFileSync(fileURLToPath(new URL(`./store-fixtures/v${version}.sql`, import.meta.url)), 'utf8')
  db.transaction(() => db.exec(sql))()
  db.close()
  return file
}

const LATEST = new Store().latestKnownVersion

describe.each([20, 39, 47])('a store the v%i build wrote', (version) => {
  it('migrates to the newest schema and keeps its projects, sessions, conversation and rules', async () => {
    const file = olderStore(version)
    const store = new Store(file)
    try {
      expect(store.schemaVersion).toBe(LATEST)
      expect(store.migrationsRun).toBe(LATEST - version)

      expect(store.projects.listProjects()).toEqual([expect.objectContaining({ id: 'p1', path: '/tmp/p1', name: 'alpha' })])
      const sessions = store.sessions.listSessions()
      expect(sessions.map((s) => s.id).sort()).toEqual(['s1', 's2'])
      expect(sessions.find((s) => s.id === 's1')).toMatchObject({
        projectId: 'p1',
        tool: 'claude',
        externalId: 'ext-s1',
        name: `seeded at v${version}`,
        autoNamed: false,
        model: 'opus',
        permissionPreset: 'ask',
      })

      expect(store.messages.loadMessages('s1').map((m) => [m.seq, m.role, m.kind, m.payload])).toEqual([
        [1, 'user', 'text', { type: 'user_message', sessionId: 's1', text: 'find the galaxy colour policy' }],
        [2, 'assistant', 'text', { type: 'message_delta', sessionId: 's1', role: 'assistant', text: 'the galaxy colour policy lives in docs' }],
        [3, 'system', 'tool_call', { type: 'tool_call', sessionId: 's1', callId: 'c1', summary: { tool: 'Read', title: 'Read: docs/colour.md', paths: ['docs/colour.md'] } }],
        [4, 'system', 'tool_result', { type: 'tool_result', sessionId: 's1', callId: 'c1', ok: true, summary: 'nebula purple is the default' }],
        [5, 'assistant', 'text', { type: 'message_delta', sessionId: 's1', role: 'assistant', text: 'done reading' }],
      ])
      expect(store.messages.loadMessages('s2').map((m) => m.payload)).toEqual([{ type: 'user_message', sessionId: 's2', text: 'hello second' }])

      expect((await store.messages.searchMessages('galaxy colour')).map((h) => [h.sessionId, h.seq])).toEqual(
        expect.arrayContaining([['s1', 1], ['s1', 2]]),
      )
      expect(await store.messages.searchMessages('galaxy colour')).toHaveLength(2)
      expect(await store.messages.searchMessages('docs/colour.md')).toEqual([])

      expect(store.permissions.listApprovalRules()).toEqual([expect.objectContaining({ scope: 'project', projectId: 'p1', matcher: 'npm test', decision: 'allow' })])
    } finally {
      await store.messages.stopSearches()
      store.close()
    }

    const again = new Store(file)
    expect(again.migrationsRun).toBe(0)
    again.close()
  })

  it('has no usage_facts table afterwards: the fixture has it, v56 drops it (#423)', () => {
    const file = olderStore(version)
    const tables = (path: string) => {
      const db = new Database(path)
      try {
        return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((t) => t.name)
      } finally {
        db.close()
      }
    }
    expect(tables(file)).toContain('usage_facts')
    new Store(file).close()
    expect(tables(file)).not.toContain('usage_facts')
  })
})

describe('a store that says how far a session was read, not which stop was seen (#3098)', () => {
  it.each([4, 5, 6])('of a stop whose last row is 5, read up to %i: gone when read to it, listed when not, and the same after this build wrote the row', (readTo) => {
    const file = olderStore(47)
    new Store(file).close()
    const db = new Database(file)
    db.prepare(`UPDATE sessions SET state = 'waiting_input', interruption = '{"reason":"quit","at":5}', last_read_seq = ? WHERE id = 's1'`).run(readTo)
    db.close()
    const loaded = () => {
      const store = new Store(file)
      try {
        const s = store.sessions.listSessions().find((x) => x.id === 's1')!
        store.sessions.upsertSession(s)
        return inInbox(s)
      } finally {
        store.close()
      }
    }
    expect([loaded(), loaded()]).toEqual(readTo < 5 ? [true, true] : [false, false])
  })

  it.each([4, 5])('of a stop this build wrote and an older one then read up to %i of 5: gone when read to it, listed when not', (readTo) => {
    const store = new Store(olderStore(47))
    const row = () => store.sessions.listSessions().find((x) => x.id === 's1')!
    store.sessions.upsertSession({ ...row(), state: 'waiting_input', interruption: { reason: 'quit', at: 5 } })
    expect(inInbox(row())).toBe(true)
    ;(store as unknown as { db: Database.Database }).db.prepare(`UPDATE sessions SET last_read_seq = ? WHERE id = 's1'`).run(readTo)
    expect(inInbox(row())).toBe(readTo < 5)
    store.close()
  })
})

describe('a store written before a question’s choices had a column (v69, #1630)', () => {
  it('migrates with its mail intact, shows a question without choices, and an older build’s insert leaves the column empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-mail-choices-'))
    dirs.push(dir)
    const file = join(dir, 'store.db')
    const first = new Store(file)
    const written = (first as unknown as { db: Database.Database }).db
    const at = 1_800_000_000_000
    const row = { id: 'h1.m_1', sender: 'session:h1/a', kind: 'message', needs_reply: 1, root_id: 'h1.m_1', body: 'Which?', facts: '{}', created_at: at }
    written
      .prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, facts, created_at) VALUES (@id, @sender, @kind, @needs_reply, @root_id, @body, @facts, @created_at)`)
      .run(row)
    written.exec(`ALTER TABLE mail DROP COLUMN choices`)
    written.pragma('user_version = 69')
    written.close()

    const second = new Store(file)
    expect(second.migrationsRun).toBe(20)
    expect(second.mailbox.messages.message('h1.m_1')).toMatchObject({ body: 'Which?', choices: null })
    const db = (second as unknown as { db: Database.Database }).db
    db.prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, facts, created_at) VALUES ('h1.m_2', 'session:h1/a', 'message', 1, 'h1.m_2', 'old', '{}', ?)`).run(at)
    expect(second.mailbox.messages.message('h1.m_2')).toMatchObject({ body: 'old', choices: null })
    db.close()
  })
})

describe('a store written before a chain’s subject had a column (v70, #2229)', () => {
  it('migrates with its mail intact, reads no subject, and an older build’s insert leaves the column empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-mail-subject-'))
    dirs.push(dir)
    const file = join(dir, 'store.db')
    const first = new Store(file)
    const written = (first as unknown as { db: Database.Database }).db
    const at = 1_800_000_000_000
    written
      .prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, facts, created_at) VALUES ('h1.m_1', 'session:h1/a', 'message', 1, 'h1.m_1', 'Ship it?', '{}', ?)`)
      .run(at)
    written.exec(`ALTER TABLE mail DROP COLUMN subject`)
    written.pragma('user_version = 70')
    written.close()

    const second = new Store(file)
    expect(second.migrationsRun).toBe(19)
    expect(second.mailbox.messages.message('h1.m_1')).toMatchObject({ body: 'Ship it?', subject: null })
    const db = (second as unknown as { db: Database.Database }).db
    db.prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, facts, choices, created_at) VALUES ('h1.m_2', 'session:h1/a', 'message', 1, 'h1.m_2', 'old', '{}', NULL, ?)`).run(at)
    expect(second.mailbox.messages.message('h1.m_2')).toMatchObject({ body: 'old', subject: null })
    db.close()
  })
})

describe('a store holding mail an earlier build held (v71, #2243)', () => {
  it('ends the holds today’s gate would not hold, keeps what it would hold whoever held it, and leaves every other row as it was', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-mail-holds-'))
    dirs.push(dir)
    const file = join(dir, 'store.db')
    const first = new Store(file)
    first.projects.addProject({ id: 'px', path: join(dir, 'px'), name: 'Pex' })
    first.projects.addProject({ id: 'pt', path: join(dir, 'pt'), name: 'Pet' })
    first.projects.addProject({ id: 'pb', path: join(dir, 'pb'), name: 'Pbe' })
    first.projects.setProjectTrusted('pt', true)
    const written = (first as unknown as { db: Database.Database }).db
    written.prepare(`INSERT INTO sessions (id, project_id, tool, name, is_orchestrator, created_at) VALUES ('b', 'pb', 'claude', 'b', 0, 0)`).run()
    written.prepare(`INSERT INTO sessions (id, project_id, tool, name, is_orchestrator, created_at, deleted_at) VALUES ('t', 'pb', 'claude', 't', 0, 0, 1)`).run()
    const at = 1_800_000_000_000
    const message = written.prepare(`INSERT INTO mail (id, sender, sender_project, kind, needs_reply, root_id, body, facts, created_at) VALUES (?, 'session:h1/a', ?, ?, 1, ?, 'hi', '{}', ?)`)
    const recipient = written.prepare(
      `INSERT INTO mail_recipients (message_id, recipient, due_at, held, settled, attempts, last_error, attempt_at) VALUES (?, ?, ?, ?, ?, 2, 'x', ?)`,
    )
    const rows: [string, string, string | null, string | null, string][] = [
      ['m_budget', 'budget', 'legacy', 'px', 'message'],
      ['m_untrusted', 'policy', 'legacy', 'px', 'message'],
      ['m_trusted', 'policy', 'legacy', 'pt', 'message'],
      ['m_no_project', 'policy', 'legacy', null, 'message'],
      ['m_same_project', 'policy', 'legacy', 'pb', 'message'],
      ['m_task', 'policy', 'legacy', 'px', 'task'],
      ['m_trashed', 'policy', 'legacy', 'px', 'message'],
      ['m_new_policy', 'policy', null, 'pt', 'message'],
      ['m_loop', 'loop', 'legacy', 'pt', 'message'],
      ['m_uncertain', 'uncertain', 'legacy', null, 'message'],
      ['m_failed', 'failed', null, null, 'message'],
    ]
    for (const [id, held, settled, project, kind] of rows) {
      message.run(`h1.${id}`, project, kind, `h1.${id}`, at)
      recipient.run(`h1.${id}`, id === 'm_trashed' ? 'session:h1/t' : 'session:h1/b', at, held, settled, at)
    }
    written.pragma('user_version = 71')
    written.close()

    const second = new Store(file)
    expect(second.migrationsRun).toBe(18)
    const read = new Database(file, { readonly: true })
    const waiting = read
      .prepare<[], { id: string; held: string }>(`SELECT message_id AS id, held FROM mail_recipients WHERE held IS NOT NULL AND held NOT IN ('released', 'dismissed', 'link') AND read_at IS NULL AND COALESCE(settled, '') <> 'gone'`)
      .all()
      .map((r) => `${r.id.slice(3)}:${r.held}`)
    read.close()
    expect(waiting.sort()).toEqual(['m_failed:failed', 'm_loop:loop', 'm_new_policy:policy', 'm_uncertain:uncertain', 'm_untrusted:policy'])
    const db = (second as unknown as { db: Database.Database }).db
    const ended = db
      .prepare(`SELECT message_id AS id, held, settled, attempts, last_error AS err, attempt_at AS at FROM mail_recipients WHERE held = 'dismissed' ORDER BY message_id`)
      .all()
    expect(ended.map((r) => (r as { id: string }).id)).toEqual(['h1.m_budget', 'h1.m_no_project', 'h1.m_same_project', 'h1.m_task', 'h1.m_trashed', 'h1.m_trusted'])
    for (const r of ended) expect(r).toMatchObject({ settled: 'done', attempts: 0, err: null, at: null })
    expect(db.prepare(`SELECT held, settled, attempts, last_error AS err FROM mail_recipients WHERE message_id = 'h1.m_new_policy'`).get()).toEqual({ held: 'policy', settled: null, attempts: 2, err: 'x' })
    db.close()
  })
})

describe('what started a turn, across a rollback (v84, #2816)', () => {
  it('a mark an older build ran a turn past reads as none, so its turn is listed; the newest turn’s mark reads back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-turn-by-'))
    dirs.push(dir)
    const store = new Store(join(dir, 'store.db'))
    const session: SessionInfo = {
      id: 's1', projectId: null, kind: 'worker', tool: 'claude', externalId: null, name: 's1', autoNamed: false, state: 'waiting_input',
      lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null, serviceTier: null,
      permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
      ...sessionLiveDefaults(), turnBy: 'agentMail',
    }
    const said = (seq: number) => ({ sessionId: 's1', seq, role: 'assistant' as const, kind: 'text' as const, payload: { text: `answer ${seq}` }, ts: seq })
    store.sessions.upsertSession({ ...session, turnBy: null })
    store.messages.appendMessages([said(1)])
    store.sessions.upsertSession(session)
    const turnBy = () => store.sessions.listSessions().find((s) => s.id === 's1')?.turnBy
    expect(turnBy()).toBe('agentMail')

    const db = (store as unknown as { db: Database.Database }).db
    db.prepare(`UPDATE sessions SET state = 'waiting_input' WHERE id = 's1'`).run()
    store.messages.appendMessages([said(2)])
    expect(turnBy()).toBeNull()
    db.close()
  })
})
