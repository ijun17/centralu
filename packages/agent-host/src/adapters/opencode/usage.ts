import { z } from 'zod'
import type { UsageSnapshot } from '@cc/protocol'
import { tryParseJson } from '../../kernel/json-value.js'
import type { LocalUsage } from '../contract.js'
import { localUsageReader } from '../usage-read.js'

type Row = NonNullable<UsageSnapshot['totals']>['rows'][number]

const Stats = z.object({
  sessions: z.number(),
  prompts: z.number(),
  tokens: z.object({ input: z.number(), output: z.number(), cache: z.object({ read: z.number(), write: z.number() }) }),
  cost: z.number(),
})

export function parseStats(stdout: string): LocalUsage {
  const stats = Stats.safeParse(tryParseJson(stdout)).data
  if (!stats) return {}
  const { sessions, prompts, tokens, cost } = stats
  const rows: Row[] = [
    { id: 'sessions', label: 'Sessions', value: sessions, unit: 'count' },
    { id: 'prompts', label: 'Prompts', value: prompts, unit: 'count' },
    { id: 'input', label: 'Input', value: tokens.input, unit: 'tokens' },
    { id: 'output', label: 'Output', value: tokens.output, unit: 'tokens' },
    { id: 'cache-read', label: 'Cache read', value: tokens.cache.read, unit: 'tokens' },
    { id: 'cache-write', label: 'Cache write', value: tokens.cache.write, unit: 'tokens' },
    { id: 'cost', label: 'Cost', value: cost, unit: 'usd' },
  ]
  return { totals: { scope: 'all time', rows } }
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
