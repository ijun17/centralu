import { describe, expect, it } from 'vitest'
import { footprintOf, readFootprint } from '../e2e/vm-regions.js'

const GPU = `com.apple.WebKit.GPU.Development [82728]: 64-bit    Footprint: 228 MB (16384 bytes per page)
  Dirty      Clean  Reclaimable    Regions    Category
 101 MB        0 B          0 B         46    Owned physical footprint (unmapped) (graphics)
  78 MB        0 B       243 MB        190    IOSurface
  21 MB        0 B          0 B          7    Malloc Large
  12 MB        0 B          0 B         90    IOAccelerator (graphics)
  64 KB        0 B          0 B          2    IOAccelerator
 228 MB      20 MB       256 MB       5470    TOTAL
`

const CONTENT = `com.apple.WebKit.WebContent.Development [82732]: 64-bit    Footprint: 129 MB (16384 bytes per page)
  12 MB        0 B      2272 KB          5    Malloc Large
4000 KB        0 B          0 B          1    Untagged (graphics)
 129 MB      68 MB        76 MB       5486    TOTAL
`

describe('what a perf-memory sample reads of a process from footprint (#2894)', () => {
  it("takes footprint's own total and every category's dirty size, as macOS 27 prints them, so the categories account for the total", () => {
    expect(footprintOf(GPU)).toEqual({
      totalMB: 228,
      regionsMB: {
        'Owned physical footprint (unmapped) (graphics)': 101,
        IOSurface: 78,
        'Malloc Large': 21,
        'IOAccelerator (graphics)': 12,
        IOAccelerator: 64 / 1024,
      },
    })
    expect(footprintOf(CONTENT)).toEqual({ totalMB: 129, regionsMB: { 'Malloc Large': 12, 'Untagged (graphics)': 4000 / 1024 } })
  })

  it('never reads the column header or the TOTAL row as a category', () => {
    expect(footprintOf('x [1]: 64-bit    Footprint: 228 MB (16384 bytes per page)\n  Dirty      Clean  Reclaimable    Regions    Category\n 228 MB      20 MB       256 MB       5470    TOTAL\n')?.regionsMB).toEqual({})
  })

  it('reads output without its Footprint total as unreadable, rather than as a process of 0 MB', () => {
    expect(footprintOf('footprint: process 99999 not found\n')).toBeNull()
  })

  it.skipIf(process.platform === 'darwin')('reads nothing off macOS, so a run elsewhere skips the regions instead of failing', () => {
    expect(readFootprint(process.pid)).toBeNull()
  })
})
