/**
 * Step 80 (#2633): two roles, so the row facts the old tool profiles were read from go: `scope_session_ids` and `role_append` are set to
 * null, and nothing else of a row changes. The build of v79 is this build's `Store` with step 80 left out.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from './store.js'
import type { MigrationStep } from './store/migrations/context.js'

let newest = 80

class Build extends Store {
  protected override migrationSteps(): MigrationStep[] {
    return super.migrationSteps().filter((s) => s.to <= newest)
  }

  get raw(): Database.Database {
    return this.db
  }

  upgrade(to: number): void {
    newest = to
    try {
      this.migrate()
    } finally {
      newest = 80
    }
  }
}

function open(version: number): Build {
  newest = version
  try {
    return new Build()
  } finally {
    newest = 80
  }
}

const stores: Build[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
})

function seed(store: Build, id: string, kind: 'worker' | 'coordinator', appId: string | null) {
  store.sessions.upsertSession({
    id, projectId: 'p1', kind, tool: 'claude', externalId: `ext-${id}`, name: id, autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0,
    createdAt: 1, waitingSince: null, live: false, model: 'opus', effort: null, verbosity: null, serviceTier: null, permissionPreset: 'normal',
    importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId, ...sessionLiveDefaults(),
  })
}

type Row = Record<string, unknown>
const rows = (db: Database.Database): Row[] => db.prepare<unknown[], Row>(`SELECT * FROM sessions ORDER BY id`).all()

describe('store step 80', () => {
  it("clears a coordinator's members and a builder's role text, and leaves the rest of every row as it was", () => {
    const before = open(79)
    stores.push(before)
    before.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    seed(before, 'coord', 'coordinator', null)
    seed(before, 'builder', 'worker', 'notes')
    seed(before, 'plain', 'worker', null)
    // What a build of v79 wrote for them: the coordinator's members and the builder's role text
    before.raw.prepare(`UPDATE sessions SET scope_session_ids = ?, role_append = ? WHERE id = 'coord'`).run('["plain","builder"]', 'You lead the team.')
    before.raw.prepare(`UPDATE sessions SET role_append = ? WHERE id = 'builder'`).run('You build the notes app.')
    const was = rows(before.raw)
    expect(was.filter((r) => r.scope_session_ids !== null || r.role_append !== null).map((r) => r.id)).toEqual(['builder', 'coord'])

    before.upgrade(80)
    expect(before.raw.pragma('user_version', { simple: true })).toBe(80)
    expect(rows(before.raw)).toEqual(was.map((r) => ({ ...r, scope_session_ids: null, role_append: null })))
  })
})
