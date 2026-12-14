import { execFileSync } from 'node:child_process'

export type Footprint = { totalMB: number; regionsMB: Record<string, number> }

const UNIT_MB = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 } as const
const SIZE = /([\d.]+)\s+(B|KB|MB|GB)/

export function footprintOf(footprintText: string): Footprint {
  const mb = (size: string, unit: string) => Number(size) * UNIT_MB[unit as keyof typeof UNIT_MB]
  const head = footprintText.match(new RegExp(`Footprint:\\s+${SIZE.source}`))
  const regionsMB: Record<string, number> = {}
  for (const line of footprintText.split('\n')) {
    const m = line.match(/^\s*([\d.]+)\s+(B|KB|MB|GB)\s+[\d.]+\s+(?:B|KB|MB|GB)\s+[\d.]+\s+(?:B|KB|MB|GB)\s+\d+\s+(.+?)\s*$/)
    if (!m || m[3] === 'TOTAL') continue
    regionsMB[m[3]!] = (regionsMB[m[3]!] ?? 0) + mb(m[1]!, m[2]!)
  }
  return { totalMB: head ? mb(head[1]!, head[2]!) : 0, regionsMB }
}

export const REGIONS_SKIPPED = 'regions are read with macOS footprint(1) only'

export function readFootprint(pid: number): Footprint | null {
  if (process.platform !== 'darwin') return null
  return footprintOf(execFileSync('footprint', ['-p', String(pid)], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }).toString())
}
