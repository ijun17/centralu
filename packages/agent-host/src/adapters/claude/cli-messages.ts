import type { NormalizedEvent } from '@cc/protocol'
import { str, type Json } from './json.js'

export function conversationResetEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const trigger = str(m.trigger)
  out.push({ type: 'conversation_reset', sessionId, ...(trigger ? { trigger } : {}) })
  return out
}

export function activeGoalEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const v = (m.value ?? null) as Json | null
  out.push({
    type: 'goal',
    sessionId,
    goal: v
      ? {
          objective: str(v.condition),
          status: 'active',
          ...(typeof v.iterations === 'number' ? { iterations: v.iterations } : {}),
          ...(str(v.last_reason) ? { reason: str(v.last_reason) } : {}),
        }
      : null,
  })
  return out
}

export function systemEvents(m: Json, sessionId: string): NormalizedEvent[] {
  switch (str(m.subtype)) {
    case 'informational':
      return informationalEvents(m, sessionId)
    case 'notification':
      return notificationEvents(m, sessionId)
    case 'api_retry':
      return apiRetryEvents(m, sessionId)
    case 'status':
      return statusEvents(m, sessionId)
    case 'local_command_output':
      return localCommandOutputEvents(m, sessionId)
    case 'compact_boundary':
      return compactBoundaryEvents(m, sessionId)
    default:
      return []
  }
}

function informationalEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const text = str(m.content).trim()
  const level = str(m.level)
  if (text && level !== 'info') {
    const hook = /\bblocked by hook\b/.test(text)
    out.push({
      type: 'notice',
      sessionId,
      level: level === 'warning' ? 'warning' : 'info',
      text,
      from: 'Claude Code',
      label: hook ? 'hook' : 'notice',
      ...(hook ? { audience: 'you' as const } : {}),
    })
  }
  return out
}

function notificationEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const text = str(m.text).trim()
  if (!text || str(m.key) === 'error-compacting-conversation') return out
  const color = str(m.color)
  const priority = str(m.priority)
  const level = color === 'error' ? 'error' : color === 'warning' || priority === 'high' || priority === 'immediate' ? 'warning' : 'info'
  out.push({ type: 'notice', sessionId, level, text, from: 'Claude Code', label: 'notice' })
  return out
}

function apiRetryEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const status = typeof m.error_status === 'number' ? `${m.error_status} ` : ''
  const delay = typeof m.retry_delay_ms === 'number' ? ` in ${m.retry_delay_ms}ms` : ''
  console.error(
    `[claude] ${sessionId.slice(0, 8)} retrying after: ${status}${str(m.error, 'connection error')} (attempt ${String(m.attempt ?? '?')}/${String(m.max_retries ?? '?')}${delay})`,
  )
  out.push({ type: 'activity', sessionId, activity: 'retrying' })
  return out
}

function statusEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  out.push({ type: 'activity', sessionId, activity: m.status === 'compacting' ? 'compacting' : null })
  if (str(m.compact_result) === 'failed') {
    out.push({ type: 'compaction', sessionId, failed: true, reason: str(m.compact_error, 'Unknown reason') })
  }
  return out
}

function localCommandOutputEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const content = str(m.content)
  if (content) out.push({ type: 'message_delta', sessionId, role: 'assistant', text: content })
  return out
}

function compactBoundaryEvents(m: Json, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const meta = (m.compact_metadata ?? {}) as Json
  out.push({
    type: 'compaction',
    sessionId,
    id: str(m.uuid) || undefined,
    failed: false,
    before: typeof meta.pre_tokens === 'number' ? meta.pre_tokens : undefined,
    after: typeof meta.post_tokens === 'number' ? meta.post_tokens : undefined,
    ...(meta.trigger === 'manual' || meta.trigger === 'auto' ? { trigger: meta.trigger } : {}),
  })
  return out
}
