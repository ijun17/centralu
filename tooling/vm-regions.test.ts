import { describe, expect, it } from 'vitest'
import { dirtyRegionsMB, readRegionsMB } from '../e2e/vm-regions.js'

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

describe('the GPU and WebContent regions a perf-memory sample reads from footprint (#2894)', () => {
  it("takes each named region's dirty size from macOS footprint's table, as macOS 27 prints it", () => {
    expect(dirtyRegionsMB(GPU)).toEqual({ graphicsUnmapped: 101, ioSurface: 78, mallocLarge: 21, ioAccelerator: 12 })
    expect(dirtyRegionsMB(CONTENT)).toEqual({ mallocLarge: 12, untaggedGraphics: 4000 / 1024 })
  })

  it('ignores the header, the totals and regions it does not follow, rather than reading them as a region', () => {
    expect(dirtyRegionsMB('  Dirty      Clean  Reclaimable    Regions    Category\n 228 MB      20 MB       256 MB       5470    TOTAL\n  64 KB        0 B          0 B          2    IOAccelerator\n')).toEqual({})
  })

  it.skipIf(process.platform === 'darwin')('reads nothing off macOS, so a run elsewhere skips the regions instead of failing', () => {
    expect(readRegionsMB(process.pid)).toBeNull()
  })
})
