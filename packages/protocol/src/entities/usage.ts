import { z } from 'zod'
import { ToolName } from './ids.js'

export const TokenUsage = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number().default(0),
  cacheCreationTokens: z.number().default(0),
  costUsd: z.number().optional(),
})
export type TokenUsage = z.infer<typeof TokenUsage>

export const RequestInput = z.object({
  inputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  agent: z.string().optional(),
  cacheTtl: z.enum(['5m', '1h']).optional(),
  cacheWrite1hTokens: z.number().optional(),
  cacheWrite5mTokens: z.number().optional(),
  model: z.string().optional(),
})
export type RequestInput = z.infer<typeof RequestInput>

export const RebuildCause = z.enum([
  'cold_start',
  'subagent',
  'new_process',
  'model_change',
  'compaction',
  'thread_restart',
  'instructions',
  'launch_settings',
  'expired',
  'probably_expired',
  'unknown',
])
export type RebuildCause = z.infer<typeof RebuildCause>

const CacheCounts = z.object({
  requests: z.number(),
  inputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number(),
  rebuilds: z.number(),
  rebuildCauses: z.record(z.string(), z.number()).optional(),
  rebuildTokens: z.number().optional(),
})

export const CacheSessionStats = z.object({
  sessionId: z.string(),
  name: z.string(),
  ...CacheCounts.shape,
})
export type CacheSessionStats = z.infer<typeof CacheSessionStats>

export const CacheWindowStats = CacheCounts.extend({
  id: z.string(),
  label: z.string(),
  since: z.string(),
  cacheReadCost: z.number().optional(),
  cacheWriteCost: z.number().optional(),
  expiredIdleMs: z.object({ min: z.number(), max: z.number() }).optional(),
  sessions: z.array(CacheSessionStats),
})
export type CacheWindowStats = z.infer<typeof CacheWindowStats>

export const CacheStats = z.object({
  writes: z.boolean(),
  countingSince: z.string(),
  windows: z.array(CacheWindowStats),
})
export type CacheStats = z.infer<typeof CacheStats>

export const UsageHistoryBy = z.enum(['session', 'project', 'model', 'tool'])
export type UsageHistoryBy = z.infer<typeof UsageHistoryBy>

export const UsageHistoryReadings = z.object({
  tool: ToolName,
  account: z.string(),
  window: z.string(),
  label: z.string(),
  scope: z.string().nullable(),
  points: z.array(z.object({ at: z.string(), percent: z.number(), resetsAt: z.string().nullable() })),
})
export type UsageHistoryReadings = z.infer<typeof UsageHistoryReadings>

export const UsageHistoryRow = z.object({
  period: z.string(),
  key: z.string(),
  name: z.string(),
  requests: z.number(),
  inputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number(),
  cacheCreation5mTokens: z.number(),
  cacheCreation1hTokens: z.number(),
  outputTokens: z.number(),
  rebuilds: z.number(),
  rebuildCauses: z.record(z.string(), z.number()),
})
export type UsageHistoryRow = z.infer<typeof UsageHistoryRow>

export const UsageHistory = z.object({
  by: UsageHistoryBy,
  readings: z.array(UsageHistoryReadings),
  rows: z.array(UsageHistoryRow),
  recordedSince: z.string().optional(),
})
export type UsageHistory = z.infer<typeof UsageHistory>

export const UsageWindow = z.object({
  id: z.string(),
  label: z.string(),
  percent: z.number(),
  resetsAt: z.string().nullable().default(null),
  scope: z.string().nullable().default(null),
  primary: z.boolean().optional(),
})
export type UsageWindow = z.infer<typeof UsageWindow>

export const UsageProvider = z.object({
  id: z.string(),
  label: z.string(),
  plan: z.string().nullable().default(null),
  windows: z.array(UsageWindow).default([]),
  reason: z.string().optional(),
})
export type UsageProvider = z.infer<typeof UsageProvider>

export const LimitResets = z.object({
  left: z.number(),
  nextExpiresAt: z.string().nullable().default(null),
})
export type LimitResets = z.infer<typeof LimitResets>

export const UsageSnapshot = z.object({
  plan: z.string().nullable().default(null),
  windows: z.array(UsageWindow).default([]),
  daily: z.array(z.object({ date: z.string(), tokens: z.number() })).default([]),
  totals: z
    .object({
      scope: z.string(),
      asOf: z.number().optional(),
      rows: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          value: z.number().nullable(),
          unit: z.enum(['count', 'tokens', 'usd']),
        }),
      ),
    })
    .optional(),
  providers: z.array(UsageProvider).optional(),
  limitResets: LimitResets.optional(),
})
export type UsageSnapshot = z.infer<typeof UsageSnapshot>
