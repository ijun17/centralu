import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerGuard, SETTLE_MS } from './answerGuard.js'

let now = 0
beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => vi.restoreAllMocks())

describe('what the answer keys act on, changing by itself (#3094)', () => {
  it('waits half a second for what took the place of one that left, at once or after a gap', () => {
    for (const gap of [0, 5_000]) {
      const guard = answerGuard()
      guard.shows('s1', 'r1')
      guard.shows('s1', null)
      now += gap
      guard.shows('s1', 'r2')
      expect(guard.waits(), `${gap} ms`).toBe(true)
      now += SETTLE_MS - 1
      expect(guard.waits(), `${gap} ms`).toBe(true)
      now += 1
      expect(guard.waits(), `${gap} ms`).toBe(false)
    }
  })

  it('does not wait for the first, the one after an answer from here, one the person moved to, or another session’s', () => {
    const guard = answerGuard()
    guard.shows('s1', 'a', null, ['a', 'b', 'c'])
    expect(guard.waits()).toBe(false)
    guard.shows('s1', 'b', { id: 'a' }, ['b', 'c'])
    expect(guard.waits()).toBe(false)
    guard.shows('s1', 'c', null, ['b', 'c'])
    expect(guard.waits()).toBe(false)
    guard.shows('s2', 'd')
    expect(guard.waits()).toBe(false)
  })

  it('an answer from here counts for the one it answered, not for the next', () => {
    const guard = answerGuard()
    const once = { id: 'a' }
    guard.shows('s1', 'a')
    guard.shows('s1', 'b', once)
    guard.shows('s1', 'c', once)
    expect(guard.waits()).toBe(true)
    now += SETTLE_MS
    guard.shows('s1', 'a', once)
    now += SETTLE_MS
    guard.shows('s1', 'b', once)
    expect(guard.waits(), 'the same thing back, and gone by itself this time').toBe(true)
  })

  it('an answer from here that empties the list is spent there, not when the same line is back and leaves by itself', () => {
    const guard = answerGuard()
    const done = { id: 'a' }
    guard.shows('s1', 'a')
    guard.shows('s1', null, done)
    guard.shows('s1', 'a', done, ['a'])
    expect(guard.waits()).toBe(false)
    guard.shows('s1', 'b', done, ['b'])
    expect(guard.waits()).toBe(true)
  })

  it('an answer given before the guard began is not taken for one that leaves now', () => {
    const before = { id: 'a' }
    const guard = answerGuard(before)
    guard.shows('s1', 'a', before)
    guard.shows('s1', 'b', before)
    expect(guard.waits()).toBe(true)
  })

  it('a move of the person’s ends the wait', () => {
    const guard = answerGuard()
    guard.shows('s1', 'a')
    guard.shows('s1', 'b', null, ['b', 'c'])
    expect(guard.waits()).toBe(true)
    guard.shows('s1', 'c', null, ['b', 'c'])
    expect(guard.waits()).toBe(false)
  })
})
