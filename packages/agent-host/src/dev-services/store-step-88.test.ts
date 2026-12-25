import { describe, expect, it } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { close, open, session, storeFile, type Build } from './store-mirrored-names.test-helpers.js'
import { plansOf } from './stored-rows.test-helpers.js'

const marker = (sessionId: string, seq: number, payload: object): StoredMessage => ({ sessionId, seq, role: 'system', kind: 'marker', payload, ts: seq })
const said = (sessionId: string, seq: number): StoredMessage => ({ sessionId, seq, role: 'assistant', kind: 'text', payload: { type: 'handoff', fromSessionId: 'no marker', text: 'said' }, ts: seq })

function filled(file: string): Build {
  const s = open(87, file)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  for (const id of ['old', 'heir', 'other']) {
    session(s, id, null)
    s.messages.appendMessages([1, 2, 3].map((seq) => said(id, seq)))
  }
  s.messages.appendMessages([
    marker('heir', 4, { type: 'handoff', fromSessionId: 'old' }),
    marker('heir', 5, { type: 'notice', text: 'once' }),
    marker('heir', 6, { type: 'notice', label: 'mail', mail: [{ messageId: 'h.m_1' }] }),
    marker('other', 4, { type: 'notice', text: 'else' }),
  ])
  return s
}

const READS: [string, (s: Build) => unknown, unknown][] = [
  ['who took over from a session', (s) => s.handoffs.handoffHeirs('old'), [{ sessionId: 'heir', trashed: false }]],
  ['every session that was handed off', (s) => s.handoffs.handoffPredecessors(), new Set(['old'])],
  ['whom a session took over from', (s) => s.handoffs.predecessorOf('heir'), 'old'],
  ['whether a waking session took over from another', (s) => s.handoffs.inheritsHandoff('heir'), true],
  ['which mail a waking session already shows', (s) => s.messages.shownMail('heir', ['h.m_1', 'h.m_2']), ['h.m_1']],
  ['the row of a mail', (s) => s.messages.mailRow('heir', 'h.m_1'), 6],
  ['whether a notice was said before', (s) => s.handoffs.hasNotice('heir', 'once'), true],
]

describe('store step 88: a session’s markers are found by their index', () => {
  it.each(READS)('%s: the answer is the same, and only markers are read for it', (_what, read, answer) => {
    const file = storeFile()
    const before = filled(file)
    expect(read(before)).toEqual(answer)
    close(before)

    const s = open(88, file)
    expect(s.migrationsRun).toBe(1)
    expect(read(s)).toEqual(answer)
    const plan = plansOf(s, () => read(s)).filter((d) => /^(SCAN|SEARCH) (m|messages)\b/.test(d))
    expect(plan).toEqual([expect.stringContaining('USING INDEX messages_markers')])
  })

  it('a build at step 87 opens the store, and a marker it writes is found by the next one', () => {
    const file = storeFile()
    close(filled(file))
    close(open(88, file))

    const back = open(87, file)
    expect([back.migrationsRun, back.schemaVersion]).toEqual([0, 88])
    back.messages.appendMessages([marker('other', 5, { type: 'handoff', fromSessionId: 'heir' }), said('heir', 4)])
    close(back)

    const s = open(88, file)
    expect(s.migrationsRun).toBe(0)
    expect([s.handoffs.handoffHeirs('heir'), s.handoffs.handoffHeirs('old')]).toEqual([[{ sessionId: 'other', trashed: false }], []])
  })
})
