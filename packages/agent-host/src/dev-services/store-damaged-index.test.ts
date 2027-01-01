import { afterEach, expect, it, vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { all, close, open, session, storeFile, type Build } from './store-mirrored-names.test-helpers.js'

afterEach(() => vi.restoreAllMocks())

const NEWEST = Number.POSITIVE_INFINITY
const TEXTS = 60

const said = (seq: number, text: string, sessionId = 's'): StoredMessage => ({ sessionId, seq, role: 'assistant', kind: 'text', payload: { text }, ts: seq })
const called = (seq: number): StoredMessage => ({ sessionId: 's', seq, role: 'system', kind: 'tool_call', payload: { callId: `c${seq}` }, ts: seq })

function damaged(sql: string): Build {
  const file = storeFile()
  const whole = open(NEWEST, file)
  whole.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  session(whole, 's', null)
  for (let seq = 1; seq <= 20; seq++) whole.messages.appendMessages([said(seq, `the harbor light ${seq}`)])
  whole.raw.unsafeMode(true).exec(sql)
  close(whole)
  return open(NEWEST, file)
}

it.each([
  ['whose inner pages are garbage, which shows only when its pieces are joined', `UPDATE messages_fts_data SET block = x'ffffffffffffff' WHERE id > 1000`],
  ['whose table is gone', `DROP TABLE messages_fts`],
])('a search index %s keeps no message from being saved (#3562)', (_what, sql) => {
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
