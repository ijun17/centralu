import { describe, expect, it } from 'vitest'
import { onBar } from './scrollShown.js'

/** A scroller's box inside its borders: 100 wide, 50 tall, at (10, 20) */
const inner = { left: 10, top: 20, right: 110, bottom: 70 }

describe("whether the pointer is on a scroller's own bar, not its content", () => {
  it('takes the vertical bar as the strip at the right, its inner edge in and the outer edge out', () => {
    expect(onBar(99, 40, inner, 10, 0)).toBe(false)
    expect(onBar(100, 40, inner, 10, 0)).toBe(true)
    expect(onBar(109.9, 40, inner, 10, 0)).toBe(true)
    expect(onBar(110, 40, inner, 10, 0)).toBe(false)
  })

  it('takes the horizontal bar as the strip at the bottom', () => {
    expect(onBar(50, 59, inner, 0, 10)).toBe(false)
    expect(onBar(50, 60, inner, 0, 10)).toBe(true)
    expect(onBar(50, 70, inner, 0, 10)).toBe(false)
  })

  it('finds no bar where the scroller takes no room for one, and none outside its box', () => {
    expect(onBar(105, 40, inner, 0, 0)).toBe(false)
    expect(onBar(105, 19, inner, 10, 10)).toBe(false)
    expect(onBar(9, 65, inner, 10, 10)).toBe(false)
  })

  it('counts the corner where both bars meet as on a bar', () => {
    expect(onBar(105, 65, inner, 10, 10)).toBe(true)
  })
})
