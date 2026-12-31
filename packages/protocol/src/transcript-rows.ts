import type { StoredMessage } from './commands.js'
import { isRecord } from './tolerant.js'
import type { NormalizedEvent, SubagentStep } from './events.js'

export type StreamRowKind = 'text' | 'reasoning'

export type RecordedRowKind = Exclude<StoredMessage['kind'], StreamRowKind | 'image'>

export function streamRowKind(e: NormalizedEvent): StreamRowKind | null {
  if (e.type === 'message_delta') return 'text'
  if (e.type === 'reasoning_delta' && e.text) return 'reasoning'
  return null
}

export type OpenStreamRow = { kind: StoredMessage['kind']; payload: unknown; aside?: boolean }

const namedMessage = (payload: unknown): string | undefined =>
  isRecord(payload) && typeof payload.messageId === 'string' ? payload.messageId : undefined

export function continuesStreamRow(open: OpenStreamRow | undefined, e: NormalizedEvent): boolean {
  const kind = streamRowKind(e)
  if (!open || !kind || open.kind !== kind) return false
  const messageId = namedMessage(e)
  const openId = namedMessage(open.payload)
  if (open.aside) return messageId !== undefined && messageId === openId
  return !(messageId && openId !== undefined && openId !== messageId)
}

export function setsAsideStreamRow(open: OpenStreamRow, e: NormalizedEvent): boolean {
  return (e.type === 'tool_call' || e.type === 'tool_result') && namedMessage(open.payload) !== undefined
}

export function recordedRowKind(e: NormalizedEvent): RecordedRowKind | null {
  switch (e.type) {
    case 'tool_call':
    case 'tool_result':
      return e.type
    case 'approval_request':
    case 'approval_resolved':
      return 'approval'
    case 'compaction':
    case 'conversation_reset':
    case 'notice':
    case 'error':
      return 'marker'
    case 'miniapp_view':
      return e.phase === 'open' || e.phase === 'rejected' ? 'app_view' : null
    default:
      return null
  }
}

export function endsStreamRow(e: NormalizedEvent): boolean {
  return (
    recordedRowKind(e) !== null ||
    e.type === 'message_image' ||
    e.type === 'turn_complete' ||
    e.type === 'error' ||
    (e.type === 'state_change' && e.state !== 'working' && e.state !== 'unchanged')
  )
}

export function appViewRecord(e: Extract<NormalizedEvent, { type: 'miniapp_view' }>): Record<string, unknown> {
  const { sessionId, callId, appId, projectId, tool, phase, reason } = e
  return { type: 'app_view', sessionId, callId, appId, projectId, tool, phase, ...(reason ? { reason } : {}) }
}

export function subagentStepRow(step: SubagentStep): Pick<StoredMessage, 'kind' | 'role'> {
  const kind =
    step.type === 'message_delta' ? 'text' : step.type === 'reasoning_delta' ? 'reasoning' : step.type
  return { kind, role: kind === 'text' || kind === 'reasoning' ? 'assistant' : 'system' }
}

export function keepsSubagentStep(step: SubagentStep): boolean {
  return !((step.type === 'message_delta' || step.type === 'reasoning_delta') && !step.text)
}
