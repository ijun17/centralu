import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

const LATEST = new Store().latestKnownVersion
let newest = LATEST

class Versioned extends Store {
  protected override migrationSteps(): MigrationStep[] {
    return super.migrationSteps().filter((s) => s.to <= newest)
  }

  get raw(): Database.Database {
    return this.db
  }

  upgrade(to = LATEST): void {
    newest = to
    this.migrate()
  }
}

function store(version: number): Versioned {
  newest = version
  try {
    return new Versioned()
  } finally {
    newest = LATEST
  }
}

const session = (id: string, kind: SessionInfo['kind']): SessionInfo => ({
  id, projectId: null, kind, tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0,
  createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask',
  importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
})

const markers = (s: Versioned) => s.raw.prepare(`SELECT id, is_orchestrator AS old, is_assistant AS new FROM sessions ORDER BY id`).all()

const olderInsert = (s: Versioned, id: string, marker: 0 | 1) =>
  s.raw.prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at, is_orchestrator) VALUES (?, NULL, 'claude', ?, 1, ?)`).run(id, id, marker)

describe("the Assistant's marker under both names (#2133)", () => {
  it('v68 copies the marker of a store the previous build wrote', () => {
    const s = store(67)
    try {
      expect(s.raw.prepare(`SELECT name FROM pragma_table_info('sessions') WHERE name = 'is_assistant'`).all()).toEqual([])
      olderInsert(s, 'a', 1)
      olderInsert(s, 'w', 0)
      s.upgrade(68)
      expect(s.schemaVersion).toBe(68)
      expect(markers(s)).toEqual([{ id: 'a', old: 1, new: 1 }, { id: 'w', old: 0, new: 0 }])
      expect(s.sessions.assistantId()).toBe('a')
    } finally {
      s.close()
    }
  })

  it('writes only the new column, and leaves the old one as it was (#2532)', () => {
    const s = store(LATEST)
    try {
      s.sessions.upsertSession(session('a', 'assistant'))
      s.sessions.upsertSession(session('w', 'worker'))
      expect(markers(s)).toEqual([{ id: 'a', old: 0, new: 1 }, { id: 'w', old: 0, new: 0 }])
      s.raw.exec(`UPDATE sessions SET is_orchestrator = 1 WHERE id = 'a'`)
      s.sessions.upsertSession({ ...session('a', 'worker'), ...s.sessions.listSessions().find((x) => x.id === 'a') })
      expect(markers(s)).toEqual([{ id: 'a', old: 1, new: 1 }, { id: 'w', old: 0, new: 0 }])
    } finally {
      s.close()
    }
  })

  it('reads the new column after v69, which copied the old one again: the build of v67 moved the role in between', () => {
    const s = store(68)
    try {
      s.raw.prepare(`INSERT INTO sessions (id, project_id, tool, name, created_at, is_orchestrator, is_assistant) VALUES ('a', NULL, 'claude', 'a', 1, 1, 1)`).run()
      s.raw.exec(`UPDATE sessions SET is_orchestrator = 0 WHERE id = 'a'`)
      olderInsert(s, 'b', 1)
      expect(markers(s)).toEqual([{ id: 'a', old: 0, new: 1 }, { id: 'b', old: 1, new: 0 }])

      s.upgrade()
      expect(markers(s)).toEqual([{ id: 'a', old: 0, new: 0 }, { id: 'b', old: 1, new: 1 }])
      expect(s.sessions.assistantId()).toBe('b')
      expect(s.sessions.listSessions().map((x) => [x.id, x.kind])).toEqual([['a', 'worker'], ['b', 'assistant']])
    } finally {
      s.close()
    }
  })

  it('reads the new column: the build of v68, gone back to after v69, writes both', () => {
    const s = store(LATEST)
    try {
      s.sessions.upsertSession(session('a', 'orchestrator'))
      s.sessions.upsertSession(session('w', 'worker'))
      s.raw.exec(`UPDATE sessions SET is_orchestrator = 0, is_assistant = 0 WHERE id = 'a'`)
      s.raw.exec(`UPDATE sessions SET is_orchestrator = 1, is_assistant = 1 WHERE id = 'w'`)
      expect(s.sessions.assistantId()).toBe('w')
      s.raw.exec(`UPDATE sessions SET is_orchestrator = 1 WHERE id = 'a'`)
      expect(s.sessions.listSessions().map((x) => [x.id, x.kind])).toEqual([['a', 'worker'], ['w', 'assistant']])
    } finally {
      s.close()
    }
  })
})
