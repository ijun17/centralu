import { SessionInfo } from '@cc/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from './store.js'
import { countedLike, plansOf } from './stored-rows.test-helpers.js'

let s: Store
beforeEach(() => {
  s = new Store()
  const bodies = ['Assistant', 'the Assistant and the Assistant', 'nothing here', 'a long line about many other things, and at its end one Assistant']
  for (const id of ['s1', 's2', 's3']) {
    s.sessions.upsertSession(SessionInfo.parse({ id, projectId: null, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle', createdAt: 1 }))
    s.messages.appendMessages(Array.from({ length: 40 }, (_, i) => ({ sessionId: id, seq: i + 1, ts: 0, role: 'assistant' as const, kind: 'text' as const, payload: { text: `${bodies[(i + id.length) % 4]} ${i % 7}` } })))
  }
})
afterEach(() => s.close())

const place = (h: { sessionId: string; seq: number }) => `${h.sessionId}:${h.seq}`

describe('every place a word is in', () => {
  it.each(['Assistant', 'As', 'Assistant 3'])('comes in slices of rows, and in rank order is the list one ranked search gives: %s', (word) => {
    const slices = [...s.messages.matchedPlaces(word, 7)]
    expect(slices).toHaveLength(Math.ceil(120 / 7))
    expect(Math.max(...slices.map((x) => x.length))).toBeLessThanOrEqual(7)
    const ranked = slices.flat().sort((a, b) => a.rank - b.rank).map(place)
    expect(ranked.length).toBeGreaterThan(0)
    expect(ranked).toEqual(s.messages.searchMessages(word, -1).map(place))
  })

  it('looks at the rows of each slice only, and at most one more', () => {
    let looked = 0
    countedLike(s, () => looked++)
    expect([...s.messages.matchedPlaces('As', 7)].flat().length).toBeGreaterThan(0)
    expect(looked).toBeLessThanOrEqual(120 + Math.ceil(120 / 7))
  })

  it('a slice that fails after the first is an error, not a shorter list', () => {
    const slices = s.messages.matchedPlaces('Assistant', 7)
    expect(slices.next().value?.length).toBeGreaterThan(0)
    s.close()
    expect(() => slices.next()).toThrow()
    s = new Store()
  })

  it('is empty for no word and for one the index cannot take', () => {
    expect([...s.messages.matchedPlaces('  ')].flat()).toEqual([])
    expect([...s.messages.matchedPlaces('Assi\0stant')].flat()).toEqual([])
  })
})

it('messages before a seq are found by that seq, not by a walk from the end of the session', () => {
  expect(s.messages.loadMessages('s1', 3, 20).map((m) => m.seq)).toEqual([17, 18, 19])
  expect(s.messages.loadMessages('s1', 3).map((m) => m.seq)).toEqual([38, 39, 40])
  expect(plansOf(s, () => s.messages.loadMessages('s1', 3, 20)).join(' | ')).toContain('(session_id=? AND seq<?)')
})
