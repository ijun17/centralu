import { describe, expect, it } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { close, open, session, storeFile, type Build } from './store-mirrored-names.test-helpers.js'
import { plansOf } from './stored-rows.test-helpers.js'

const marker = (sessionId: string, seq: number, payload: object): StoredMessage => ({ sessionId, seq, role: 'system', kind: 'marker', payload, ts: seq })
const wrote = (sessionId: string, seq: number, payload: object): StoredMessage => ({ sessionId, seq, role: 'user', kind: 'text', payload: { text: 'go on', ...payload }, ts: seq })

function filled(file: string): Build {
  const s = open(92, file)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  for (const id of ['old', 'heir', 'other', 'c', 'b', 'a']) session(s, id, null)
  s.messages.appendMessages([
    wrote('heir', 1, { byPerson: true }),
    wrote('heir', 2, { byPerson: true, from: 'session:h1/old' }),
    { ...wrote('heir', 3, { byPerson: true }), role: 'assistant' },
    marker('heir', 4, { type: 'handoff', fromSessionId: 'old' }),
    marker('heir', 5, { type: 'notice', fromSessionId: 'other' }),
    marker('heir', 6, { type: 'handoff', fromSessionId: '' }),
    marker('heir', 7, { type: 'handoff', fromSessionId: 5 }),
    marker('other', 4, { type: 'handoff' }),
    marker('other', 5, {}),
    ...['b', 'a', 'c'].map((id) => marker(id, 9, { type: 'handoff', fromSessionId: 'other' })),
  ])
  s.raw.exec(`UPDATE messages SET payload = '{cut' WHERE session_id = 'other' AND seq = 5`)
  return s
}

const READS: [string, (s: Build) => unknown, unknown, string][] = [
  ['who took over from a session', (s) => s.handoffs.handoffHeirs('old'), [{ sessionId: 'heir', trashed: false }], 'messages_handoffs'],
  ['who took over from a session nobody took over from', (s) => s.handoffs.handoffHeirs('heir'), [], 'messages_handoffs'],
  ['who took over at the same moment', (s) => s.handoffs.handoffHeirs('other').map((h) => h.sessionId), ['a', 'b', 'c'], 'messages_handoffs'],
  ['every session that was handed off', (s) => s.handoffs.handoffPredecessors(), new Set(['old', 'other']), 'messages_handoffs'],
  ['that the person wrote since', (s) => s.messages.personWroteSince('heir', 0, 'an answer'), true, 'messages_by_person'],
  ['that the person wrote nothing since', (s) => s.messages.personWroteSince('heir', 1, 'an answer'), false, 'messages_by_person'],
]

describe('store step 93: hand-offs and what the person wrote are found by their own index', () => {
  it.each(READS)('%s: the answer is the same, and no other row is read for it', (_what, read, answer, index) => {
    const file = storeFile()
    const before = filled(file)
    expect(read(before)).toEqual(answer)
    close(before)

    const s = open(93, file)
    expect(s.migrationsRun).toBe(1)
    expect(read(s)).toEqual(answer)
    const plan = plansOf(s, () => read(s)).filter((d) => /^(SCAN|SEARCH) (m|messages)\b/.test(d))
    expect(plan).toEqual([expect.stringMatching(new RegExp(`USING (COVERING )?INDEX ${index}\\b`))])
  })

  it('a build at step 92 opens the store, and what it writes there is found by the next one', () => {
    const file = storeFile()
    close(filled(file))
    close(open(93, file))

    const back = open(92, file)
    expect([back.migrationsRun, back.schemaVersion]).toEqual([0, 93])
    back.messages.appendMessages([marker('other', 6, { type: 'handoff', fromSessionId: 'heir' }), wrote('heir', 9, { byPerson: true })])
    close(back)

    const s = open(93, file)
    expect(s.migrationsRun).toBe(0)
    expect(s.handoffs.handoffHeirs('heir')).toEqual([{ sessionId: 'other', trashed: false }])
    expect(s.messages.personWroteSince('heir', 8, 'an answer')).toBe(true)
  })
})
