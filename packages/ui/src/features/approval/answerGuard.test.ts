import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTLE_MS } from '../../app/drawnWait.js'
import { answerGuard } from './answerGuard.js'

let now = 0
const atOnce = (then: () => void) => {
  then()
  return () => {}
}
beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => vi.restoreAllMocks())

describe('what the answer keys act on, changing by itself (#3094)', () => {
  it('waits half a second for what took the place of one that left, at once or after a gap', () => {
    for (const gap of [0, 5_000]) {
      const guard = answerGuard(null, atOnce)
      guard.shows('s1', 'r1')
      guard.shows('s1', null)
      now += gap
      guard.shows('s1', 'r2')
      expect(guard.waits(now), `${gap} ms`).toBe(true)
      now += SETTLE_MS - 1
      expect(guard.waits(now), `${gap} ms`).toBe(true)
      now += 1
      expect(guard.waits(now), `${gap} ms`).toBe(false)
    }
  })

  it('counts from when it is drawn, not from when it is put on the page, and by when the key was pressed', () => {
    let draw = () => {}
    const guard = answerGuard(null, (then) => {
      draw = then
      return () => (draw = () => {})
    })
    guard.shows('s1', 'a')
    guard.shows('s1', 'b')
    now += 2 * SETTLE_MS
    expect(guard.waits(now), 'not drawn yet').toBe(true)
    draw()
    const drawnAt = now
    now += 2 * SETTLE_MS
    expect(guard.waits(drawnAt + SETTLE_MS - 1), 'pressed early, heard late').toBe(true)
    expect(guard.waits(drawnAt + SETTLE_MS)).toBe(false)
    guard.shows('s1', 'c')
    guard.shows('s1', 'd', null, ['c', 'd'])
    draw()
    expect(guard.waits(now), 'moved on before the picture').toBe(false)
  })

  it('does not wait for the first, the one after an answer from here, one the person moved to, or another session’s', () => {
    const guard = answerGuard(null, atOnce)
    guard.shows('s1', 'a', null, ['a', 'b', 'c'])
    expect(guard.waits(now)).toBe(false)
    guard.shows('s1', 'b', { id: 'a' }, ['b', 'c'])
    expect(guard.waits(now)).toBe(false)
    guard.shows('s1', 'c', null, ['b', 'c'])
    expect(guard.waits(now)).toBe(false)
    guard.shows('s2', 'd')
    expect(guard.waits(now)).toBe(false)
  })

  it('an answer from here counts for the one it answered, not for the next', () => {
    const guard = answerGuard(null, atOnce)
    const once = { id: 'a' }
    guard.shows('s1', 'a')
    guard.shows('s1', 'b', once)
    guard.shows('s1', 'c', once)
    expect(guard.waits(now)).toBe(true)
    now += SETTLE_MS
    guard.shows('s1', 'a', once)
    now += SETTLE_MS
    guard.shows('s1', 'b', once)
    expect(guard.waits(now), 'the same thing back, and gone by itself this time').toBe(true)
  })

  it('an answer from here that empties the list is spent there, not when the same line is back and leaves by itself', () => {
    const guard = answerGuard(null, atOnce)
    const done = { id: 'a' }
    guard.shows('s1', 'a')
    guard.shows('s1', null, done)
    guard.shows('s1', 'a', done, ['a'])
    expect(guard.waits(now)).toBe(false)
    guard.shows('s1', 'b', done, ['b'])
    expect(guard.waits(now)).toBe(true)
  })

  it('an answer given before the guard began is not taken for one that leaves now', () => {
    const before = { id: 'a' }
    const guard = answerGuard(before, atOnce)
    guard.shows('s1', 'a', before)
    guard.shows('s1', 'b', before)
    expect(guard.waits(now)).toBe(true)
  })

  it('a move of the person’s ends the wait', () => {
    const guard = answerGuard(null, atOnce)
    guard.shows('s1', 'a')
    guard.shows('s1', 'b', null, ['b', 'c'])
    expect(guard.waits(now)).toBe(true)
    guard.shows('s1', 'c', null, ['b', 'c'])
    expect(guard.waits(now)).toBe(false)
  })
})
