import type { UsageSnapshot } from '@cc/protocol'
import type { LocalUsage } from '../contract.js'
import { localUsageReader } from '../usage-read.js'

type Row = NonNullable<UsageSnapshot['totals']>['rows'][number]

const ROWS: { match: string; id: string; label: string; unit: Row['unit'] }[] = [
  { match: 'Sessions', id: 'sessions', label: 'Sessions', unit: 'count' },
  { match: 'Messages', id: 'messages', label: 'Messages', unit: 'count' },
  { match: 'Input', id: 'input', label: 'Input', unit: 'tokens' },
  { match: 'Output', id: 'output', label: 'Output', unit: 'tokens' },
  { match: 'Cache Read', id: 'cache-read', label: 'Cache read', unit: 'tokens' },
  { match: 'Cache Write', id: 'cache-write', label: 'Cache write', unit: 'tokens' },
  { match: 'Total Cost', id: 'cost', label: 'Cost', unit: 'usd' },
]

export function parseAmount(text: string): number | null {
  const m = /^\$?\s*([\d,]*\.?\d+)\s*([KMB])?$/i.exec(text.trim())
  const digits = m?.[1]
  if (!digits) return null
  const n = Number(digits.replace(/,/g, ''))
  if (!Number.isFinite(n)) return null
  const k = SUFFIX.get((m[2] ?? '').toUpperCase()) ?? 1
  return Math.round(n * k * 100) / 100
}

const GROUPED = /^\d{1,3}([.,\u00A0\u202F '’])\d{3}(?:\1\d{3})*$/
const LAKH = /^\d{1,2}(?:,\d{2})+,\d{3}$/
export function parseCount(text: string): number | null {
  const t = text.trim()
  if (!(/^\d+$/.test(t) || GROUPED.test(t) || LAKH.test(t))) return null
  const n = Number(t.replace(/\D/g, ''))
  return Number.isSafeInteger(n) ? n : null
}

const SUFFIX = new Map([
  ['K', 1e3],
  ['M', 1e6],
  ['B', 1e9],
])
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

export function parseStats(stdout: string): LocalUsage {
  const found = new Map<string, number | null>()
  for (const raw of stdout.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.replace(/^[│|]\s*/, '').replace(/\s*[│|]$/, '').trim()
    const cells = /^(\S.*?)\s{2,}(\S.*)$/.exec(line)
    const row = ROWS.find((r) => r.match === cells?.[1])
    if (!row || !cells?.[2] || found.has(row.id)) continue
    found.set(row.id, row.unit === 'count' ? parseCount(cells[2]) : parseAmount(cells[2]))
  }
  const rows: Row[] = ROWS.flatMap((r) => {
    const value = found.get(r.id)
    return value === undefined ? [] : [{ id: r.id, label: r.label, value, unit: r.unit }]
  })
  return rows.length > 0 ? { totals: { scope: 'all time', rows } } : {}
}

const NOTHING: LocalUsage = {}

const MIN_FRESH_MS = 60_000
const FRESH_PER_RUN = 10
const FAIL_MS = 60_000
const SOFT_MS = 3_000
const STATS_RUN_MS = 5 * 60_000

export function openCodeUsageReader(
  run: (timeoutMs: number) => Promise<string>,
  now: () => number = Date.now,
): (ask?: { settle?: boolean; seed?: LocalUsage }) => Promise<LocalUsage> {
  return localUsageReader({
    freshMs: (tookMs) => Math.max(MIN_FRESH_MS, tookMs * FRESH_PER_RUN),
    failMs: FAIL_MS,
    softMs: SOFT_MS,
    now,
    fallback: () => NOTHING,
    onFail: (e) => console.error(`[usage] opencode: could not read the totals: ${e.message}`),
    read: async () => {
      const read = parseStats(await run(STATS_RUN_MS))
      return read.totals ? { ...read, totals: { ...read.totals, asOf: now() } } : read
    },
  })
}
