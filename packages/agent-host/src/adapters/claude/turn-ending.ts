import type { NormalizedEvent } from '@cc/protocol'
import { tokenCount } from '../token-usage.js'
import { saysPlanLimit, usageLimit } from '../usage-limit.js'
import { asObj, finite, type Obj } from '../../kernel/json-value.js'
import { str, type Json } from './json.js'

export function rateLimitEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const info = (m.rate_limit_info ?? {}) as Json
  if (str(info.status) === 'rejected') {
    const resetsAt = typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined
    out.push({
      type: 'limit_reached',
      sessionId,
      resumeAt: resetsAt,
      windowMins: str(info.rateLimitType) === 'five_hour' ? 300 : undefined,
    })
  }
  return out
}

export function modelWindow(modelUsage: Obj, model: string): number | null {
  const usage = asObj(modelUsage[model] ?? Object.values(modelUsage).find((u) => asObj(u).canonicalModel === model))
  return finite(usage.contextWindow) || null
}

export function resultEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const modelUsage = (m.modelUsage ?? {}) as Record<string, Json>
  const models = Object.values(modelUsage)
  if (models.length > 0) {
    const sum = (field: string) => models.reduce((n, u) => n + tokenCount(u[field]), 0)
    out.push({
      type: 'usage_update',
      sessionId,
      tokens: {
        inputTokens: sum('inputTokens'),
        outputTokens: sum('outputTokens'),
        cacheReadTokens: sum('cacheReadInputTokens'),
        cacheCreationTokens: sum('cacheCreationInputTokens'),
        costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : undefined,
      },
    })
  }
  if (str(m.subtype) !== 'success' || m.is_error === true) {
    const errors = Array.isArray(m.errors) ? m.errors.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
    const message = str(m.result) || errors.join('\n') || `Turn failed: ${str(m.subtype)}`
    out.push({
      type: 'error',
      sessionId,
      error: { code: 'internal', message, retryable: true, ...(saysPlanLimit(message) ? { data: usageLimit(message, false) } : {}) },
    })
  } else {
    out.push(m.structured_output === undefined ? { type: 'turn_complete', sessionId } : { type: 'turn_complete', sessionId, output: m.structured_output })
  }
  return out
}
