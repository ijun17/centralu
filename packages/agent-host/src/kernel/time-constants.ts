export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

export const hourFloor = (at: number): number => Math.floor(at / HOUR_MS) * HOUR_MS

const UNITS: Record<string, number> = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS }

export function spanMs(text: string): number | null {
  const [, n, unit] = /^\s*(\d+)\s*([mhd])\s*$/i.exec(text) ?? []
  return n === undefined || unit === undefined ? null : Number(n) * (UNITS[unit.toLowerCase()] ?? NaN)
}
