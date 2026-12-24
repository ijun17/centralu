import { describe, expect, it } from 'vitest'
import { rowsFromMetrics, steppedTop } from './caret.js'

describe('rowsFromMetrics', () => {
  const LH = 20

  it('a single line is both the first row and the last — it must keep scrolling up and down', () => {
    expect(rowsFromMetrics(0, 20, LH)).toEqual({ first: true, last: true })
  })

  it('the middle row of text wrapped to three lines is neither the first row nor the last', () => {
    expect(rowsFromMetrics(20, 60, LH)).toEqual({ first: false, last: false })
  })

  it('the last row is the last row', () => {
    expect(rowsFromMetrics(40, 60, LH)).toEqual({ first: false, last: true })
  })

  it('a fractional height (like 16.5px) does not throw off the row count', () => {
    expect(rowsFromMetrics(16.5, 33, 16.5)).toEqual({ first: false, last: true })
    expect(rowsFromMetrics(0, 33, 16.5)).toEqual({ first: true, last: false })
  })

  it('returns null when it cannot be measured — the caller falls back to the old judgment (counting newlines)', () => {
    expect(rowsFromMetrics(0, 0, 0)).toBeNull()
    expect(rowsFromMetrics(0, 20, Number.NaN)).toBeNull()
  })
})

describe('steppedTop', () => {
  it('puts a caret that stepped to the end of a wrapped row on that row, though its offset is the start of the next', () => {
    expect(steppedTop(20, 20, { top: 20, dir: -1 })).toBe(0)
    expect(steppedTop(40, 20, { top: 0, dir: 1 })).toBe(20)
  })

  it('leaves the caret where it is measured otherwise', () => {
    expect(steppedTop(20, 20, null)).toBe(20)
    expect(steppedTop(20, 20, { top: 40, dir: -1 })).toBe(20)
    expect(steppedTop(0, 20, { top: 60, dir: -1 })).toBe(0)
  })
})
