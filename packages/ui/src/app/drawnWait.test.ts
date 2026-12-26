import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drawnWait, SETTLE_MS } from './drawnWait.js'

let now = 0
let asked = new Map<number, FrameRequestCallback>()
let id = 0

function frame(): void {
  const due = asked
  asked = new Map()
  for (const run of due.values()) run(now)
}

beforeEach(() => {
  now = 10_000
  asked = new Map()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    asked.set(++id, run)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (gone: number) => asked.delete(gone))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('counts from the frame after the one that draws the change, since a callback runs before its own frame is drawn (#3297)', () => {
  const wait = drawnWait()
  const drawn = vi.fn()
  expect(wait.waits(now), 'nothing changed yet').toBe(false)
  wait.begin(drawn)
  frame()
  now += 2 * SETTLE_MS
  expect(wait.waits(now), 'its frame is not drawn yet').toBe(true)
  expect(drawn).not.toHaveBeenCalled()
  frame()
  expect(drawn).toHaveBeenCalledOnce()
  expect(wait.waits(now + SETTLE_MS - 1)).toBe(true)
  expect(wait.waits(now + SETTLE_MS)).toBe(false)
})

it('a second change before the first is drawn, or an end, leaves no count of the first behind (#3297)', () => {
  const wait = drawnWait()
  const [first, second] = [vi.fn(), vi.fn()]
  wait.begin(first)
  frame()
  wait.begin(second)
  frame()
  expect(wait.waits(now + 2 * SETTLE_MS), 'the second is not drawn yet').toBe(true)
  frame()
  expect(second).toHaveBeenCalledOnce()
  wait.begin(first)
  wait.end()
  frame()
  frame()
  expect(first).not.toHaveBeenCalled()
  expect(wait.waits(now)).toBe(false)
})
