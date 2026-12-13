import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { catchDroppedWheel } from './droppedWheel.js'

class FakeElement {
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  parentElement: FakeElement | null = null
  overflowY = 'visible'
}

/** The conversation: a box 500 high holding 5000, at 3000; `scrolled` fires its scroll listeners */
function stream() {
  const el = Object.assign(new FakeElement(), { scrollTop: 3000, scrollHeight: 5000, clientHeight: 500, overflowY: 'auto' })
  const listeners = new Set<() => void>()
  const scrollBy = vi.fn()
  const box = Object.assign(el, {
    scrollBy,
    addEventListener: (_: string, f: () => void) => listeners.add(f),
    removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  })
  return { box, scrollBy, scrolled: () => listeners.forEach((f) => f()) }
}

const wheel = (deltaY: number, target: unknown = null) => ({ deltaY, deltaMode: 0, defaultPrevented: false, ctrlKey: false, target }) as unknown as WheelEvent

let frames: FrameRequestCallback[] = []
const runFrames = (n: number) => {
  for (let i = 0; i < n; i++) {
    const now = frames
    frames = []
    for (const f of now) f(0)
  }
}

beforeEach(() => {
  frames = []
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
  vi.stubGlobal('getComputedStyle', (el: FakeElement) => ({ overflowY: el.overflowY }))
  vi.spyOn(performance, 'now').mockReturnValue(10_000)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('catchDroppedWheel (#2792)', () => {
  it('applies a wheel the browser did not scroll for, once, after the frames it waits', () => {
    const { box, scrollBy } = stream()
    catchDroppedWheel(box as unknown as HTMLElement, wheel(-400), 9_900)
    runFrames(3)
    expect(scrollBy).not.toHaveBeenCalled()
    runFrames(5)
    expect(scrollBy.mock.calls).toEqual([[{ top: -400 }]])
  })

  it('leaves alone a wheel the browser scrolled for', () => {
    const { box, scrollBy, scrolled } = stream()
    catchDroppedWheel(box as unknown as HTMLElement, wheel(-400), 9_900)
    runFrames(2)
    scrolled()
    runFrames(5)
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it('leaves alone a wheel long after the pointer arrived, one past the edge, and one a box inside can take', () => {
    const late = stream()
    catchDroppedWheel(late.box as unknown as HTMLElement, wheel(-400), 8_000)
    const top = stream()
    top.box.scrollTop = 0
    catchDroppedWheel(top.box as unknown as HTMLElement, wheel(-400), 9_900)
    const outer = stream()
    const inner = Object.assign(new FakeElement(), { scrollTop: 50, scrollHeight: 400, clientHeight: 200, overflowY: 'auto', parentElement: outer.box })
    catchDroppedWheel(outer.box as unknown as HTMLElement, wheel(-400, inner), 9_900)
    runFrames(8)
    expect([late.scrollBy, top.scrollBy, outer.scrollBy].map((f) => f.mock.calls.length)).toEqual([0, 0, 0])
  })
})
