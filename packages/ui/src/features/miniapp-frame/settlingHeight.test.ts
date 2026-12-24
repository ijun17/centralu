import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_FRAMES, settlingHeight } from './settlingHeight.js'

let due: FrameRequestCallback[]

function drawFrames(count: number) {
  for (let i = 0; i < count; i++) {
    const now = due
    due = []
    for (const run of now) run(0)
  }
}

beforeEach(() => {
  due = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => due.push(run))
})
afterEach(() => vi.unstubAllGlobals())

describe('settlingHeight', () => {
  it.each([1, QUIET_FRAMES - 1])('stops a page that answers every height with another one, %i frames later', (frames) => {
    const take = settlingHeight()
    const given = [400, 300, 400, 300, 400, 300].map((asked) => {
      const height = take(asked, 800)
      drawFrames(frames)
      return height
    })
    expect(given).toEqual([400, 300, 400, 400, 400, 400])
  })

  it('follows a section that opens and closes once at once', () => {
    const take = settlingHeight()
    expect([100, 400, 100].map((asked) => take(asked, 800))).toEqual([100, 400, 100])
  })

  it('still follows growth while it holds a page', () => {
    const take = settlingHeight()
    expect([400, 300, 400, 300, 500].map((asked) => take(asked, 800))).toEqual([400, 300, 400, 400, 500])
  })

  it('shrinks again once the page has been quiet', () => {
    const take = settlingHeight()
    for (const asked of [400, 300, 400]) take(asked, 800)
    drawFrames(QUIET_FRAMES)
    expect(take(300, 800)).toBe(300)
  })

  it.each([
    ['as they come', [400, 800, 400, 800]],
    ['after the last width is set', [400, 800, 800, 800]],
  ])('ends at the height of the last width when a panel is dragged in one go, reports arriving %s', (_, widths) => {
    const take = settlingHeight()
    const given = [600, 300, 600, 300].map((asked, i) => take(asked, widths[i]!))
    expect(given).toEqual([600, 300, 600, 300])
  })

  it('draws no more frames once the page is quiet', () => {
    settlingHeight()(100, 800)
    drawFrames(QUIET_FRAMES)
    expect(due).toEqual([])
  })
})
