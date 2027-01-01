import type Database from 'better-sqlite3'
import { SessionInfo } from '@cc/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAY_STOP } from '../os/worker-reads.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from './store.js'
import { plansOf } from './stored-rows.test-helpers.js'

const dbOf = (s: Store) => (s as unknown as { db: Database.Database }).db
const KEPT = { projectId: null, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false }

let dir: string
let s: Store
let filed: Store
const fill = (store: Store) => {
  const bodies = ['Assistant', 'the Assistant and the Assistant', 'nothing here', 'a long line about many other things, and at its end one Assistant']
  for (const id of ['s3', 's1', 's2', 'gone']) {
    store.sessions.upsertSession(SessionInfo.parse({ id, projectId: null, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle', createdAt: 1 }))
    store.messages.appendMessages(Array.from({ length: 40 }, (_, i) => ({ sessionId: id, seq: i + 1, ts: 0, role: 'assistant' as const, kind: 'text' as const, payload: { text: `${bodies[(i + id.length) % 4]} ${i % 7}` } })))
  }
  store.trash.moveToTrash('gone', KEPT)
  return store
}
beforeEach(() => {
  dir = tempRoot('cc-search-')
  s = fill(new Store())
  filed = fill(new Store(`${dir}/store.db`))
})
afterEach(async () => {
  s.close()
  await filed.messages.stopSearches()
  filed.close()
  await removeTree(dir)
})

const OLD = {
  ranked: `SELECT session_id as sessionId, seq, body FROM messages_fts WHERE messages_fts MATCH ? AND session_id NOT IN (SELECT id FROM sessions WHERE deleted_at IS NOT NULL) ORDER BY rank LIMIT ?`,
  latest: `SELECT session_id as sessionId, seq, body FROM messages_fts WHERE body LIKE ? AND session_id NOT IN (SELECT id FROM sessions WHERE deleted_at IS NOT NULL) ORDER BY seq DESC LIMIT ?`,
}

describe('a search through every conversation', () => {
  it.each(['Assistant', 'As', 'Assistant 3', 'about many'])('answers what the one query on the host answered, in its order, equal ranks and archived sessions included: %s', async (word) => {
    const [sql, wanted] = word.length < 3 ? [OLD.latest, `%${word}%`] : [OLD.ranked, `"${word}"`]
    filed.trash.moveToTrash('s1', KEPT)
    await filed.trash.purgeSession('s1')
    dbOf(filed).exec('VACUUM')
    for (const store of [s, filed])
      for (const limit of [5, -1]) {
        const before = dbOf(store).prepare<unknown[], { sessionId: string; seq: number; body: string }>(sql).all(wanted, limit)
        expect(before.length).toBeGreaterThan(0)
        expect(await store.messages.searchMessages(word, limit)).toEqual(before)
        expect((await store.messages.placesOf(word, limit)).map(({ sessionId, seq }) => ({ sessionId, seq }))).toEqual(before.map(({ sessionId, seq }) => ({ sessionId, seq })))
      }
  })

  it('leaves out a session archived while the search ran', async () => {
    const running = s.messages.searchMessages('Assistant', -1)
    s.trash.moveToTrash('s2', KEPT)
    expect(new Set((await running).map((h) => h.sessionId))).toEqual(new Set(['s1', 's3']))
  })

  it.each(['seq = 900', `session_id = 's2'`])('does not answer with another message that took the row of a deleted one: %s', async (other) => {
    const before = await s.messages.searchMessages('Assistant', -1)
    const running = s.messages.searchMessages('Assistant', -1)
    dbOf(s).prepare(`UPDATE messages_fts SET ${other} WHERE session_id = 's1' AND seq = 2`).run()
    const left = before.filter((h) => h.sessionId !== 's1' || h.seq !== 2)
    expect(left).toHaveLength(before.length - 1)
    expect(await running).toEqual(left)
  })

  it('is empty for no word and for one the index cannot take', async () => {
    for (const store of [s, filed]) {
      expect(await store.messages.searchMessages('  ')).toEqual([])
      expect(await store.messages.searchMessages('Assi\0stant')).toEqual([])
    }
  })
})

it('a search inside one session is the same on the thread of its own', async () => {
  const here = await s.messages.searchSession('s1', 'assistant')
  expect(here.length).toBeGreaterThan(0)
  expect(here.map((h) => h.seq)).toEqual(here.map((h) => h.seq).sort((a, b) => b - a))
  expect(await filed.messages.searchSession('s1', 'assistant')).toEqual(here)
})

it.each([
  ['two letters, through every text', 160, (x: Store) => x.messages.placesOf('zz')],
  ['one session', 40, (x: Store) => x.messages.searchSession('s1', 'zz')],
])('a stop can end it at every row it looks at: %s', async (_name, rows, search) => {
  let ends = 0
  dbOf(s).function(MAY_STOP, { varargs: true }, () => (ends++, 1))
  expect(await search(s)).toEqual([])
  expect(ends).toBe(rows)
})

it('a word of two characters is found though it takes four units to write', async () => {
  s.messages.appendMessages([{ sessionId: 's1', seq: 41, ts: 0, role: 'assistant', kind: 'text', payload: { text: 'done 🎉🚀' } }])
  for (const word of ['🎉🚀', '🎉']) expect((await s.messages.placesOf(word)).map(({ sessionId, seq }) => [sessionId, seq])).toEqual([['s1', 41]])
})

it('the replies of one session that hold a path come from the index, past no other row of it', () => {
  const path = '/work/"a" 가나/plan.html'
  const row = (sessionId: string, seq: number, role: 'assistant' | 'user', kind: 'text' | 'reasoning', text: string) => ({ sessionId, seq, ts: 0, role, kind, payload: { text } })
  s.messages.appendMessages([
    row('s1', 41, 'assistant', 'text', `see ${path}`), row('s1', 42, 'assistant', 'text', `see ${path}.old`), row('s1', 43, 'user', 'text', `read ${path}`),
    row('s1', 44, 'assistant', 'reasoning', `maybe ${path}`), row('s2', 41, 'assistant', 'text', `also ${path}`),
  ])
  const plan = plansOf(s, () => expect(s.messages.indexedReplyTexts('s1', path).sort()).toEqual([`see ${path}`, `see ${path}.old`]))
  expect(plan).toContain('SEARCH m USING COVERING INDEX sqlite_autoindex_messages_1 (session_id=?)')
  expect(plan).toContain('SEARCH messages USING INTEGER PRIMARY KEY (rowid=?)')
})

it('takes the places of every match from the smallest index, not from the text of each, and can stop at each, when it is found and when it is placed', () => {
  let looked = 0
  dbOf(s).function(MAY_STOP, { varargs: true }, () => (looked++, 1))
  const walk = 'SCAN m USING COVERING INDEX sqlite_autoindex_messages_1'
  expect(plansOf(s, () => s.messages.placesOf('Assistant'))).toContain(walk)
  expect(looked).toBe(120 + 90)
  expect(plansOf(s, () => s.messages.placesOf('Assistant', 20)), 'the first few matches need no walk of that index').not.toContain(walk)
  for (const limit of [-1, 20]) expect(String(plansOf(s, () => s.messages.placesOf('Assistant', limit))), 'each match asks for its own conversation').not.toMatch(/SCAN sessions/)
})

it('a search of the palette goes before those of a find that wait', async () => {
  const answered: string[] = []
  await Promise.all([
    ...['nothing', 'Assistant', 'As'].map((word) => filed.messages.placesOf(word).then(() => answered.push(word))),
    filed.messages.searchMessages('about many').then(() => answered.push('palette')),
  ])
  expect(answered).toEqual(['nothing', 'palette', 'Assistant', 'As'])
})

it('a closed store searches no more', async () => {
  expect((await filed.messages.searchMessages('Assistant')).length).toBeGreaterThan(0)
  filed.close()
  await expect(filed.messages.searchMessages('Assistant')).rejects.toThrow('closed')
})

it('messages before a seq are found by that seq, not by a walk from the end of the session', () => {
  expect(s.messages.loadMessages('s1', 3, 20).map((m) => m.seq)).toEqual([17, 18, 19])
  expect(s.messages.loadMessages('s1', 3).map((m) => m.seq)).toEqual([38, 39, 40])
  expect(plansOf(s, () => s.messages.loadMessages('s1', 3, 20)).join(' | ')).toContain('(session_id=? AND seq<?)')
})
