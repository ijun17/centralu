import { describe, expect, it } from 'vitest'
import { inInbox, SessionInfo } from '@cc/protocol'
import { close, open, storeFile, type Build } from './store-mirrored-names.test-helpers.js'

const QUIT = { reason: 'quit' as const, at: 5 }

type Written = { rows?: number; readTo?: number; state?: string; interruption?: string | null }

function at89(sessions: Record<string, Written>): string {
  const file = storeFile()
  const s = open(89, file)
  s.raw.exec(`ALTER TABLE sessions ADD COLUMN last_read_seq INTEGER NOT NULL DEFAULT 0`)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  for (const [id, { rows = 5, readTo = 0, state = 'waiting_input', interruption = JSON.stringify(QUIT) }] of Object.entries(sessions)) {
    s.sessions.upsertSession(SessionInfo.parse({ id, projectId: 'p1', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle', createdAt: 1 }))
    s.messages.appendMessages(Array.from({ length: rows }, (_, i) => ({ sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { type: 'user_message', sessionId: id, text: 'hello' }, ts: 1 })))
    s.raw.prepare(`UPDATE sessions SET state = ?, interruption = ?, last_read_seq = ? WHERE id = ?`).run(state, interruption, readTo, id)
  }
  close(s)
  return file
}

const listed = (s: Build) => s.sessions.listSessions().filter(inInbox).map((x) => x.id).sort()
const stored = (s: Build) => Object.fromEntries(s.raw.prepare<[], { id: string; interruption: string | null }>(`SELECT id, interruption FROM sessions`).all().map((r) => [r.id, r.interruption]))

describe('store step 90: a stop read by the number of its last row says itself that it was seen', () => {
  it('is out of the Inbox when read to its last row, listed when not, and the same after this build wrote the row', () => {
    const file = at89({ to4: { readTo: 4 }, to5: { readTo: 5 }, to6: { readTo: 6 } })
    const s = open(90, file)
    expect(s.migrationsRun).toBe(1)
    expect(listed(s)).toEqual(['to4'])
    for (const row of s.sessions.listSessions()) s.sessions.upsertSession(row)
    close(s)
    const again = open(90, file)
    expect([again.migrationsRun, listed(again)]).toEqual([0, ['to4']])
  })

  it('stays unseen in a session without a row, where the number is only the column’s default', () => {
    const s = open(90, at89({ rowless: { rows: 0 } }))
    expect(listed(s)).toEqual(['rowless'])
  })

  it('leaves no number by which a build up to beta.116 would take a later stop as seen', () => {
    const s = open(90, at89({ read: { readTo: 5 }, working: { readTo: 5, state: 'working' }, rowless: { rows: 0, readTo: 5 } }))
    expect(s.raw.prepare(`SELECT DISTINCT last_read_seq AS n FROM sessions`).all()).toEqual([{ n: 0 }])
  })

  it('leaves a stop of a session in a turn, and what is no stop, as it was written', () => {
    const lost = JSON.stringify({ reason: 'interrupted', at: 5, undelivered: true })
    const kept: Record<string, Written> = {
      working: { state: 'working', interruption: lost },
      asking: { state: 'waiting_approval', interruption: lost },
      none: { interruption: null },
      text: { interruption: 'null' },
      broken: { interruption: '{"reason":"quit"' },
    }
    const s = open(90, at89({ ...Object.fromEntries(Object.entries(kept).map(([id, w]) => [id, { ...w, readTo: 5 }])), read: { readTo: 5 } }))
    expect(stored(s)).toEqual({ ...Object.fromEntries(Object.entries(kept).map(([id, w]) => [id, w.interruption])), read: JSON.stringify({ ...QUIT, seen: true }) })
  })
})
