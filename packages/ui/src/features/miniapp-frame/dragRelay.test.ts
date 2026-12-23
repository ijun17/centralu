import { describe, expect, it } from 'vitest'
import { pagePoint } from './dragRelay.js'

const box = { left: 17, top: 17, width: 1246, height: 351 }

describe('pagePoint', () => {
  it("adds the frame's content box to a point in the view's own coordinates (WebKit)", () => {
    expect(pagePoint({ x: 63, y: 643, width: 1246, height: 351 }, box, false)).toEqual({ x: 80, y: 660 })
  })

  it('scales a point by the content box over the view\'s own size, so a zoomed page still lines up', () => {
    const zoomed = { left: 20, top: 20, width: 1250, height: 500 }
    expect(pagePoint({ x: 100, y: -40, width: 1000, height: 400 }, zoomed, false)).toEqual({ x: 145, y: -30 })
  })

  it("takes a point already in the page's coordinates as it is (Chromium)", () => {
    expect(pagePoint({ x: 80, y: 660, width: 1246, height: 351 }, box, true)).toEqual({ x: 80, y: 660 })
  })
})
