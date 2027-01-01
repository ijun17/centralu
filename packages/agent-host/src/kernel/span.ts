import { DAY_MS, HOUR_MS, MINUTE_MS } from './time-constants.js'

const UNITS: Record<string, number> = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS }

export function spanMs(text: string): number | null {
  const [, n, unit] = /^\s*(\d+)\s*([mhd])\s*$/i.exec(text) ?? []
  return n === undefined || unit === undefined ? null : Number(n) * (UNITS[unit.toLowerCase()] ?? NaN)
}
