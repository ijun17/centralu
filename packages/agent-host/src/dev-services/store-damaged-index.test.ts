import { afterEach, expect, it, vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { all, close, open, session, storeFile, type Build } from './store-mirrored-names.test-helpers.js'

afterEach(() => vi.restoreAllMocks())

const NEWEST = Number.POSITIVE_INFINITY
const TEXTS = 60

const said = (seq: number, text: string, sessionId = 's'): StoredMessage => ({ sessionId, seq, role: 'assistant', kind: 'text', payload: { text }, ts: seq })
const called = (seq: number): StoredMessage => ({ sessionId: 's', seq, role: 'system', kind: 'tool_call', payload: { callId: `c${seq}` }, ts: seq })

function damaged(sql: string, sessions = ['s']): Build {
  const file = storeFile()
  const whole = open(NEWEST, file)
  whole.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  for (const id of sessions) {
    session(whole, id, null)
    for (let seq = 1; seq <= 20; seq++) whole.messages.appendMessages([said(seq, `the harbor light ${seq}`, id)])
  }
  whole.raw.unsafeMode(true).exec(sql)
  close(whole)
  return open(NEWEST, file)
}

const DAMAGE: [string, string][] = [
  ['whose inner pages are garbage, which shows only when its pieces are joined', `UPDATE messages_fts_data SET block = x'ffffffffffffff' WHERE id > 1000`],
  ['whose table is gone', `DROP TABLE messages_fts`],
]

it.each(DAMAGE)('a search index %s keeps no message from being saved (#3562)', (_what, sql) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = damaged(sql)
  const rows = () => all(s, `SELECT seq, payload FROM messages ORDER BY seq`)
  const wanted = rows()
  log.mockClear()

  for (let seq = 21; seq <= 20 + TEXTS * 2; seq += 2) {
    s.messages.appendMessages([said(seq, 'the harbor')])
    s.messages.appendMessages([said(seq, `the harbor light ${seq}`), called(seq + 1)])
    wanted.push({ seq, payload: JSON.stringify({ text: `the harbor light ${seq}` }) }, { seq: seq + 1, payload: JSON.stringify({ callId: `c${seq + 1}` }) })
  }
  expect(rows()).toEqual(wanted)
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[store\] saved without the search index: /))

  log.mockClear()
  expect(() => s.messages.appendMessages([said(500, 'goes with it'), said(1, 'of nobody', 'unknown')])).toThrow('FOREIGN KEY constraint failed')
  expect(rows()).toEqual(wanted)
  expect(log).not.toHaveBeenCalled()
})

const KEPT = { projectId: null, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false }

it.each(DAMAGE)('a search index %s keeps no conversation from being archived or deleted (#3571)', async (_what, sql) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = damaged(sql, ['archived', 'deleted', 'left'])
  const held = () => all(s, `SELECT session_id AS id, COUNT(*) AS n FROM messages GROUP BY 1 ORDER BY 1`)
  s.raw.prepare(`UPDATE sessions SET project_id = 'p1' WHERE id = 'left'`).run()

  expect(await s.trash.trashSession('archived', KEPT, 1)).toBe(true)
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[store\] left in the search index: /))
  log.mockClear()
  s.trash.moveToTrash('deleted', KEPT)
  expect(await s.trash.purgeSession('deleted', 1)).toBe(true)
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[store\] left in the search index: /))
  s.trash.deleteProject('p1')

  expect(s.trash.trashedIds()).toEqual(new Set(['archived', 'left']))
  expect(held()).toEqual([{ id: 'archived', n: 20 }, { id: 'left', n: 20 }])
})

it('a conversation deleted for good is in no search, though its rows stayed in the index (#3571)', async () => {
  const s = damaged(`DELETE FROM messages WHERE session_id = 'gone'; DELETE FROM sessions WHERE id = 'gone'`, ['gone', 's'])
  expect(all(s, `SELECT COUNT(*) AS n FROM messages_fts WHERE session_id = 'gone'`)).toEqual([{ n: 20 }])
  const found = [await s.messages.searchMessages('harbor'), await s.messages.placesOf('harbor'), await s.messages.placesOf('ha', 40)]
  for (const hits of found) expect(hits.map((h) => h.sessionId)).toEqual(Array.from({ length: 20 }, () => 's'))
})

it('deleting for good takes the words out of the index before it deletes the messages (#3571)', async () => {
  const s = damaged(`CREATE TRIGGER no_room BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'no room'); END`)
  s.trash.moveToTrash('s', KEPT)
  await expect(s.trash.purgeSession('s')).rejects.toThrow('no room')
  expect(all(s, `SELECT (SELECT COUNT(*) FROM messages) AS messages, (SELECT COUNT(*) FROM messages_fts) AS indexed`)).toEqual([{ messages: 20, indexed: 0 }])
})
