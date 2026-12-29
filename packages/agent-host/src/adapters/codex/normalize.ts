import { asObj, finite, str } from '../../kernel/json-value.js'
import { type NormalizedEvent, type SessionGoal } from '@cc/protocol'
import { inlineImageEvent, mcpImageEvents } from '../images.js'
import { planUpdate } from '../plan.js'
import { toolResultEvent } from '../tool-result.js'
import { childEnded, codexItemOk, fileChangesOf, itemInput, itemSummary, resultSummary } from './items.js'
import { turnError } from './model-rejected.js'
import { noticeWords } from './notices.js'
import { paramsOf } from './params.js'
import { tokenUsageEvents } from './token-readings.js'

export type Notification = { method: string; params?: unknown }

export function goalFromCodex(g: Record<string, unknown>): SessionGoal | null {
  if (str(g.status) === 'complete') return null
  return {
    objective: str(g.objective),
    status: str(g.status) || 'active',
    ...(typeof g.tokenBudget === 'number' ? { tokenBudget: g.tokenBudget } : {}),
    ...(typeof g.tokensUsed === 'number' ? { tokensUsed: g.tokensUsed } : {}),
  }
}

export class CompactionMarks {
  private readonly open = new Map<string, { kind: 'item' | 'notice'; count: number }>()

  admit(n: Notification): boolean {
    const kind = n.method === 'thread/compacted' ? 'notice' : 'item'
    const turn = str(asObj(n.params).turnId)
    const waiting = this.open.get(turn)
    if (waiting && waiting.kind !== kind) {
      if (--waiting.count === 0) this.open.delete(turn)
      return false
    }
    this.open.delete(turn)
    this.open.set(turn, { kind, count: (waiting?.count ?? 0) + 1 })
    if (this.open.size > 32) this.open.delete(this.open.keys().next().value!)
    return true
  }
}

export const messageIdOf = (id: unknown): { messageId?: string } => (typeof id === 'string' && id ? { messageId: id } : {})

const pictureAt = (sessionId: string, path: string): NormalizedEvent[] => (path ? [{ type: 'message_image', sessionId, mime: '', data: '', path }] : [])

export function normalizeNotification(sessionId: string, n: Notification): NormalizedEvent[] {
  switch (n.method) {
    case 'item/agentMessage/delta': {
      const p = paramsOf(n, 'item/agentMessage/delta')
      return [{ type: 'message_delta', sessionId, role: 'assistant', text: str(p.delta) || str(asObj(n.params).text), ...messageIdOf(p.itemId) }]
    }

    case 'item/reasoning/summaryTextDelta': {
      const p = paramsOf(n, 'item/reasoning/summaryTextDelta')
      const text = str(p.delta)
      return text ? [{ type: 'reasoning_delta', sessionId, text }] : []
    }
    case 'item/reasoning/summaryPartAdded': {
      const p = paramsOf(n, 'item/reasoning/summaryPartAdded')
      return typeof p.summaryIndex === 'number' && p.summaryIndex > 0
        ? [{ type: 'reasoning_delta', sessionId, text: '\n\n' }]
        : []
    }

    case 'turn/plan/updated': {
      const p = paramsOf(n, 'turn/plan/updated')
      return Array.isArray(p.plan) ? [planUpdate(sessionId, p.plan, 'step')] : []
    }

    case 'item/commandExecution/outputDelta': {
      const p = paramsOf(n, 'item/commandExecution/outputDelta')
      const text = str(p.delta)
      return text ? [{ type: 'tool_output_delta', sessionId, callId: str(p.itemId), text }] : []
    }

    case 'item/started': {
      const item = asObj(paramsOf(n, 'item/started').item)
      const type = str(item.type)
      if (type === 'userMessage' || type === 'reasoning' || type === 'agentMessage') return []
      if (type === 'contextCompaction') return [{ type: 'activity', sessionId, activity: 'compacting' }]
      if (type === 'enteredReviewMode') return [{ type: 'activity', sessionId, activity: 'reviewing' }]
      if (type === 'exitedReviewMode') return [{ type: 'activity', sessionId, activity: null }]
      if (type === 'imageView' || childEnded(item)) return []
      const s = itemSummary(item)
      return [{ type: 'tool_call', sessionId, callId: str(item.id), summary: s, input: itemInput(item) }]
    }

    case 'item/completed': {
      const item = asObj(paramsOf(n, 'item/completed').item)
      const type = str(item.type)
      if (type === 'agentMessage') {
        return str(item.text) ? [{ type: 'message_delta', sessionId, role: 'assistant', text: '', ...messageIdOf(item.id) }] : []
      }
      if (type === 'userMessage' || type === 'reasoning' || childEnded(item)) return []
      if (type === 'contextCompaction') {
        return [
          { type: 'activity', sessionId, activity: null },
          { type: 'compaction', sessionId, id: str(item.id) || undefined, failed: false },
        ]
      }
      if (type === 'exitedReviewMode') return [{ type: 'activity', sessionId, activity: null }]
      if (type === 'enteredReviewMode') return []
      if (type === 'imageView') return pictureAt(sessionId, str(item.path))
      const s = itemSummary(item)
      const ending = str(item.status) === 'declined' ? 'declined' : str(item.status) === 'interrupted' ? 'interrupted' : undefined
      const out: NormalizedEvent[] = [toolResultEvent(sessionId, str(item.id), codexItemOk(item), resultSummary(item), ending)]
      if (type === 'mcpToolCall') out.push(...mcpImageEvents(sessionId, asObj(item.result).content))
      if (type === 'imageGeneration') out.push(...(str(item.result) && !item.savedPath ? [inlineImageEvent(sessionId, '', str(item.result))] : pictureAt(sessionId, str(item.savedPath))))
      const moved = type === 'fileChange' ? fileChangesOf(item).flatMap((c) => (c.movePath ? [c.movePath] : [])) : []
      const paths = [...s.paths, ...moved]
      if (paths.length > 0 && str(item.status) !== 'declined') out.push({ type: 'files_touched', sessionId, paths })
      return out
    }

    case 'turn/completed': {
      const turn = asObj(paramsOf(n, 'turn/completed').turn)
      const failure = asObj(turn.error)
      if (str(turn.status) === 'interrupted' && !failure.message) return [{ type: 'state_change', sessionId, state: 'waiting_input', reason: 'interrupted' }]
      if (str(turn.status) !== 'failed' && !failure.message) return [{ type: 'turn_complete', sessionId }]
      const detail = str(failure.additionalDetails)
      return [{ type: 'error', sessionId, error: turnError([str(failure.message) || 'The turn failed', detail].filter(Boolean).join('\n'), failure.codexErrorInfo) }]
    }

    case 'turn/started':
      return [{ type: 'state_change', sessionId, state: 'working' }]

    case 'thread/tokenUsage/updated':
      return tokenUsageEvents(sessionId, paramsOf(n, 'thread/tokenUsage/updated'))

    case 'account/rateLimits/updated': {
      const snapshot = asObj(paramsOf(n, 'account/rateLimits/updated').rateLimits)
      const reachedType = str(snapshot.rateLimitReachedType)
      const reached = reachedType !== '' || snapshot.spendControlReached === true
      if (!reached) return []
      const credits = reachedType.includes('credits') || snapshot.spendControlReached === true

      const primary = asObj(snapshot.primary)
      const full = [primary, asObj(snapshot.secondary)].filter((w) => (finite(w.usedPercent) ?? 0) >= 100)
      const window = full.reduce((a, b) => ((finite(b.resetsAt) ?? 0) > (finite(a.resetsAt) ?? 0) ? b : a), full[0] ?? primary)
      const resetsAt = finite(window.resetsAt)
      return [
        {
          type: 'limit_reached',
          sessionId,
          usedPercent: finite(window.usedPercent),
          windowMins: finite(window.windowDurationMins),
          resumeAt: resetsAt ? new Date(resetsAt * 1000).toISOString() : undefined,
          ...(credits ? { credits: true } : {}),
        },
      ]
    }

    case 'thread/name/updated': {
      const title = str(paramsOf(n, 'thread/name/updated').threadName) || str(asObj(n.params).name)
      return title ? [{ type: 'session_title', sessionId, title, auto: true }] : []
    }

    case 'thread/compacted':
      return [{ type: 'compaction', sessionId, failed: false }]

    case 'thread/goal/updated':
      return [{ type: 'goal', sessionId, goal: goalFromCodex(asObj(paramsOf(n, 'thread/goal/updated').goal)) }]

    case 'thread/goal/cleared':
      return [{ type: 'goal', sessionId, goal: null }]

    case 'warning': {
      const text = str(paramsOf(n, 'warning').message).trim()
      return text ? [{ type: 'notice', sessionId, level: 'warning', text, oncePerSession: true, ...noticeWords('warning', text) }] : []
    }
    case 'configWarning':
    case 'deprecationNotice': {
      const p = paramsOf(n, n.method)
      const text = [str(p.summary).trim(), str(p.details).trim()].filter(Boolean).join('\n')
      return text ? [{ type: 'notice', sessionId, level: 'warning', text, oncePerSession: true, ...noticeWords(n.method, text) }] : []
    }
    case 'guardianWarning': {
      const text = str(paramsOf(n, 'guardianWarning').message).trim()
      return text ? [{ type: 'notice', sessionId, level: 'warning', text, ...noticeWords('guardianWarning', text) }] : []
    }

    case 'model/rerouted': {
      const p = paramsOf(n, 'model/rerouted')
      const to = str(p.toModel)
      if (!to) return []
      const reason = str(p.reason) === 'highRiskCyberActivity' ? 'it was flagged as high-risk cyber activity' : str(p.reason)
      const text = `Codex answered this turn with ${to} instead of ${str(p.fromModel) || 'the selected model'}${reason ? ` because ${reason}` : ''}`
      return [{ type: 'notice', sessionId, level: 'warning', text, ...noticeWords('model/rerouted', text) }]
    }

    case 'mcpServer/startupStatus/updated': {
      const p = paramsOf(n, 'mcpServer/startupStatus/updated')
      if (str(p.status) !== 'failed') return []
      const name = str(p.name) || 'an MCP server'
      const reauth = str(p.failureReason) === 'reauthenticationRequired' ? ' (it needs you to sign in again)' : ''
      const text = `${str(p.error).trim() || `MCP server \`${name}\` failed to start`}${reauth}`
      return [{ type: 'notice', sessionId, level: 'warning', text, ...noticeWords('mcpStartup', text, str(p.name)) }]
    }

    case 'error': {
      const p = paramsOf(n, 'error')
      const message = str(asObj(p.error).message) || str(asObj(n.params).message) || 'Unknown error'
      if (p.willRetry === true) {
        const why = str(asObj(p.error).additionalDetails)
        console.error(`[codex] ${sessionId.slice(0, 8)} retrying after: ${message}${why ? ` (${why})` : ''}`)
        return [{ type: 'activity', sessionId, activity: 'retrying' }]
      }
      if (str(p.turnId)) return []
      return [{ type: 'error', sessionId, error: turnError(message, asObj(p.error).codexErrorInfo) }]
    }

    default:
      return []
  }
}
