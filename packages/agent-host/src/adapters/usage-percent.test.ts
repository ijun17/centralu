import { describe, expect, it } from 'vitest'
import { usedPercent } from './usage-percent.js'

describe('usedPercent', () => {
  it('keeps a figure within 0 and 100, and one inside as it is', () => {
    expect(usedPercent(-3)).toBe(0)
    expect(usedPercent(140)).toBe(100)
    expect(usedPercent(42.5)).toBe(42.5)
  })
})
