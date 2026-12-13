import { describe, expect, it } from 'vitest'
import { GRID_GAP, wholePixelTracks } from './tracks.js'

describe('wholePixelTracks', () => {
  it('rounds every panel but the last down to a whole pixel and gives the last the rest, so WebKit never loses one side of a spinning ring on a fractional layout (#208)', () => {
    const share = `round(down, calc((100% - ${2 * GRID_GAP}px) / 3), 1px)`
    expect(wholePixelTracks(3)).toBe(`repeat(2, ${share}) minmax(0, 1fr)`)
  })

  it('leaves one panel the whole width, with no rounding to do', () => {
    expect(wholePixelTracks(1)).toBe('minmax(0, 1fr)')
    expect(wholePixelTracks(0)).toBe('minmax(0, 1fr)')
  })
})
