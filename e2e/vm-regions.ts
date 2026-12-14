import { execFileSync } from 'node:child_process'

export const REGIONS = {
  'Malloc Large': 'mallocLarge',
  'Owned physical footprint (unmapped) (graphics)': 'graphicsUnmapped',
  IOSurface: 'ioSurface',
  'IOAccelerator (graphics)': 'ioAccelerator',
  'Untagged (graphics)': 'untaggedGraphics',
} as const
export type Region = (typeof REGIONS)[keyof typeof REGIONS]

const UNIT_MB = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 } as const

export function dirtyRegionsMB(footprintText: string): Partial<Record<Region, number>> {
  const out: Partial<Record<Region, number>> = {}
  for (const line of footprintText.split('\n')) {
    const m = line.match(/^\s*([\d.]+)\s+(B|KB|MB|GB)\s+[\d.]+\s+(?:B|KB|MB|GB)\s+[\d.]+\s+(?:B|KB|MB|GB)\s+\d+\s+(.+?)\s*$/)
    if (!m) continue
    const region = REGIONS[m[3] as keyof typeof REGIONS]
    if (region) out[region] = (out[region] ?? 0) + Number(m[1]) * UNIT_MB[m[2] as keyof typeof UNIT_MB]
  }
  return out
}

export const REGIONS_SKIPPED = 'regions are read with macOS footprint(1) only'

export function readRegionsMB(pid: number): Partial<Record<Region, number>> | null {
  if (process.platform !== 'darwin') return null
  return dirtyRegionsMB(execFileSync('footprint', ['-p', String(pid)], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }).toString())
}
