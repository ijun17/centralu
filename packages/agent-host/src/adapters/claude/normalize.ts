import { notSignedIn, type NormalizedEvent, type RequestInput, type TokenUsage } from '@cc/protocol'
import { TouchedFiles } from '../file-changes.js'
import { addTokens, NO_TOKENS, tokenCount } from '../token-usage.js'
import { toolResultEvent } from '../tool-result.js'
import { subagentSteps } from '../subagent-steps.js'
import { UnmappedTypes } from '../unmapped.js'
import { RetryActivity } from '../retry-activity.js'
import { ClaudeBackgroundTracker } from './background-tracker.js'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'
import { activeGoalEvents, conversationResetEvents, systemEvents } from './cli-messages.js'
import { ClaudeGoalTracker } from './goal-tracker.js'
import type { ApiKeySource, SDKAssistantMessage, SDKModelRefusalFallbackMessage, SDKModelRefusalNoFallbackMessage } from '@anthropic-ai/claude-agent-sdk'
import { asObj } from '../../kernel/json-value.js'
import { messageBlocks, str, type ClaudeMessage, type UsageRead, type UserRead } from './json.js'
import { assistantEvents, backgroundLaunch, requestInputTokens, streamEventEvents, userEvents } from './model-messages.js'
import { ProgressNotes } from './progress-notes.js'
import { ClaudeTaskPlan } from './task-plan.js'
import { agentReport, agentStats, editedPaths, toolSummary } from './tool-summary.js'
import { rateLimitEvents, resultEvents } from './turn-ending.js'

export { ClaudeBackgroundTracker, ClaudeGoalTracker, toolSummary }

const NOT_LOGGED_IN = /^Not logged in\b/
const OWN_KEYS: readonly unknown[] = ['ANTHROPIC_API_KEY', 'apiKeyHelper'] satisfies ApiKeySource[]

export type ClaudeLaunchedSettings = { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null }

export function normalizeMessage(
  msg: ClaudeMessage,
  sessionId: string,
  opts?: {
    textStreamed?: boolean
    reasoningStreamed?: boolean
    thoughtIsNote?: boolean
    notes?: ProgressNotes
  },
): NormalizedEvent[] {
  const out: NormalizedEvent[] = []

  if (msg.type === 'assistant' || msg.type === 'user' || msg.type === 'stream_event') {
    const parent = str(msg.parent_tool_use_id)
    if (parent && msg.type === 'stream_event') return out
    if (parent) return subagentSteps(sessionId, parent, normalizeMessage({ ...msg, parent_tool_use_id: null }, sessionId, opts?.notes ? { notes: opts.notes } : undefined))
  }

  switch (msg.type) {
    case 'conversation_reset':
      return conversationResetEvents(msg, sessionId)
    case 'system':
      return systemEvents(msg, sessionId)
    case 'active_goal':
      return activeGoalEvents(msg, sessionId)
    case 'stream_event':
      return streamEventEvents(msg, sessionId, opts)
    case 'assistant':
      return assistantEvents(msg, sessionId, opts)
    case 'user':
      return userEvents(msg, sessionId)
    case 'rate_limit_event':
      return rateLimitEvents(msg, sessionId)
    case 'result':
      return resultEvents(msg, sessionId)
    default:
      return out
  }
}

export const CLAUDE_KNOWN_TYPES: ReadonlySet<string> = new Set([
  'assistant', 'user', 'result', 'stream_event', 'rate_limit_event', 'active_goal', 'system/init', 'system/status',
  'system/compact_boundary', 'system/local_command_output', 'system/task_notification',
  'system/background_tasks_changed', 'system/task_started', 'system/task_updated',
  'conversation_reset', 'system/informational', 'system/notification', 'system/api_retry',
  'system/model_refusal_fallback', 'system/model_refusal_no_fallback',
  'tool_progress', 'system/task_progress', 'system/hook_started', 'system/hook_progress', 'system/hook_response',
  'system/thinking_tokens',
  'system/commands_changed', 'command_lifecycle', 'system/permission_denied',
  'system/control_request_progress', 'system/plugin_install', 'system/session_state_changed',
  'system/worker_shutting_down', 'system/files_persisted', 'system/elicitation_complete', 'prompt_suggestion',
  'system/mirror_error',
])

function ttlOf(split: unknown): { cacheTtl?: '5m' | '1h'; cacheWrite1hTokens?: number; cacheWrite5mTokens?: number } {
  const c = asObj(split)
  const hour = Number(c.ephemeral_1h_input_tokens ?? 0)
  const five = Number(c.ephemeral_5m_input_tokens ?? 0)
  const amounts = {
    ...(Number.isFinite(hour) && 'ephemeral_1h_input_tokens' in c ? { cacheWrite1hTokens: Math.max(0, hour) } : {}),
    ...(Number.isFinite(five) && 'ephemeral_5m_input_tokens' in c ? { cacheWrite5mTokens: Math.max(0, five) } : {}),
  }
  if (hour > 0) return { cacheTtl: '1h', ...amounts }
  if (five > 0) return { cacheTtl: '5m', ...amounts }
  return {}
}

function readingOf(events: readonly NormalizedEvent[]): TokenUsage | undefined {
  for (const e of events) if (e.type === 'usage_update') return e.tokens
  return undefined
}

export class ClaudeStreamNormalizer {
  private textStreamed = false
  private reasoningStreamed = false
  private readonly notes = new ProgressNotes()
  private stopping = false
  private ownKey = false
  private readonly background = new Set<string>()
  private streamMessageId: string | undefined
  private readonly requestsSeen: string[] = []
  private lastTokens: TokenUsage | null = null
  private resultTokens: TokenUsage | null = null
  private sinceResult: TokenUsage = NO_TOKENS
  private heldRequest: { id: string; request: RequestInput } | null = null
  private readonly taskPlan: ClaudeTaskPlan
  private readonly touched: TouchedFiles
  readonly goal: ClaudeGoalTracker
  private readonly unmapped: UnmappedTypes

  readonly tasks: ClaudeBackgroundTracker
  private readonly retry: RetryActivity
  private held: { text: string; label: string; messageId?: string; signedOut?: true } | null = null

  constructor(
    private readonly sessionId: string,
    private readonly settings: () => ClaudeLaunchedSettings = () => ({ model: null, effort: null, verbosity: null, serviceTier: null }),
  ) {
    this.goal = new ClaudeGoalTracker(sessionId)
    this.touched = new TouchedFiles(sessionId)
    this.taskPlan = new ClaudeTaskPlan(sessionId)
    this.unmapped = new UnmappedTypes('claude', sessionId, CLAUDE_KNOWN_TYPES)
    this.tasks = new ClaudeBackgroundTracker(sessionId)
    this.retry = new RetryActivity(sessionId)
  }

  private refusalEvents(m: SDKModelRefusalFallbackMessage | SDKModelRefusalNoFallbackMessage): NormalizedEvent[] {
    const explanation = str(m.api_refusal_explanation)
    if (m.subtype === 'model_refusal_no_fallback') {
      const category = str(m.api_refusal_category)
      const text = str(m.content).trim() || explanation || `The model declined to answer${category ? ` (${category})` : ''}`
      this.held = { text, label: 'refusal' }
      return []
    }
    const from = str(m.original_model, 'the model')
    const to = str(m.fallback_model)
    if (str(m.scope) === 'local') {
      console.error(`[claude] ${this.sessionId.slice(0, 8)} a subagent's answer came from ${to} after ${from} declined`)
      return []
    }
    if (!to) return []
    const text =
      str(m.content).trim() ||
      `${from} declined to answer, so Claude Code switched this session to ${to}${explanation ? `: ${explanation}` : ''}`
    return [
      { type: 'notice', sessionId: this.sessionId, level: 'warning', text, from: 'Claude Code', label: 'model switch' },
      { type: 'settings_changed', sessionId: this.sessionId, ...this.settings(), model: to, by: 'tool' },
    ]
  }

  private withRequest(m: SDKAssistantMessage, events: NormalizedEvent[], subagent: boolean): NormalizedEvent[] {
    const id = str(m.message?.id)
    const usage: UsageRead | null | undefined = m.message?.usage
    const fresh = !!usage && !(id && this.requestsSeen.includes(id))
    if (!subagent) {
      const request = readingOf(events)
      if (request && fresh) this.sinceResult = addTokens(this.sinceResult, request)
      if (request) {
        const running = addTokens(this.resultTokens ?? NO_TOKENS, this.sinceResult)
        events = events.map((e) => (e.type === 'usage_update' ? { ...e, tokens: running } : e))
        this.lastTokens = running
      }
    }
    if (!id || !usage || !fresh) return events
    this.requestsSeen.push(id)
    if (this.requestsSeen.length > 32) this.requestsSeen.shift()
    const request: RequestInput = {
      ...requestInputTokens(usage),
      ...(subagent ? { agent: str(m.parent_tool_use_id) } : {}),
      ...ttlOf(usage.cache_creation),
      ...(str(m.message?.model) ? { model: str(m.message?.model) } : {}),
    }
    if (subagent) {
      return this.lastTokens ? [...events, { type: 'usage_update', sessionId: this.sessionId, tokens: this.lastTokens, request }] : events
    }
    if (id === this.streamMessageId) {
      const earlier = this.releaseRequest()
      this.heldRequest = { id, request }
      return [...earlier, ...events]
    }
    return events.map((e) => (e.type === 'usage_update' ? { ...e, request } : e))
  }

  private releaseRequest(outputTokens?: number): NormalizedEvent[] {
    const held = this.heldRequest
    this.heldRequest = null
    if (!held || !this.lastTokens) return []
    const request = outputTokens ? { ...held.request, outputTokens } : held.request
    return [{ type: 'usage_update', sessionId: this.sessionId, tokens: this.lastTokens, request }]
  }

  private touch(events: NormalizedEvent[]): NormalizedEvent[] {
    const out: NormalizedEvent[] = []
    for (const e of events) {
      out.push(e)
      const step = e.type === 'subagent_event' ? e.step : e
      if (step.type === 'tool_call') this.touched.call(step.callId, editedPaths(step.summary))
      else if (step.type === 'tool_result') out.push(...this.touched.result(step.callId, step.ok))
    }
    return out
  }

  private followTasks(m: UserRead | undefined, events: NormalizedEvent[]): NormalizedEvent[] {
    const results = messageBlocks(m?.message).filter((b) => b.type === 'tool_result')
    const record = m && results.length === 1 && typeof m.tool_use_result === 'object' && m.tool_use_result !== null ? asObj(m.tool_use_result) : undefined
    const out: NormalizedEvent[] = []
    for (const e of events) {
      out.push(e)
      if (e.type === 'tool_call') this.taskPlan.call(e.callId, e.summary.tool, e.input)
      else if (e.type === 'tool_result') out.push(...this.taskPlan.result(e.callId, e.ok, e.output ?? '', record))
    }
    return out
  }

  stopped(): void {
    this.stopping = true
  }

  stopFailed(): void {
    this.stopping = false
  }

  private followRetry(type: string, events: NormalizedEvent[]): NormalizedEvent[] {
    const out = events.filter((e) => e.type !== 'activity' || this.retry.admit(e.activity))
    const resumed = type === 'stream_event' || type === 'assistant' ? this.retry.resumed() : null
    if (resumed) out.unshift(resumed)
    if (type === 'result') this.retry.ended()
    return out
  }

  push(msg: ClaudeMessage): NormalizedEvent[] {
    const type = msg.type
    const subagent = 'parent_tool_use_id' in msg && str(msg.parent_tool_use_id) !== ''
    this.unmapped.note(msg.type === 'system' ? `system/${str(msg.subtype)}` : type)
    const tasks = this.tasks.push(msg, this.background)
    if (msg.type === 'system' && msg.subtype === 'init') this.ownKey = OWN_KEYS.includes(msg.apiKeySource)

    if (msg.type === 'system' && msg.subtype === 'task_notification') {
      const callId = str(msg.tool_use_id)
      if (!this.background.delete(callId)) return tasks
      const status = str(msg.status, 'completed')
      const usage = asObj(msg.usage)
      const output = agentReport(str(msg.summary), agentStats(usage.tool_uses, usage.duration_ms, status))
      return [...tasks, toolResultEvent(this.sessionId, callId, status === 'completed', output)]
    }

    if (msg.type === 'user' && !subagent) {
      const launched = backgroundLaunch(msg)
      if (launched) this.background.add(launched)
    }

    if (msg.type === 'system' && (msg.subtype === 'model_refusal_fallback' || msg.subtype === 'model_refusal_no_fallback')) {
      return [...tasks, ...this.refusalEvents(msg)]
    }

    let events = [
      ...tasks,
      ...normalizeMessage(msg, this.sessionId, {
        textStreamed: this.textStreamed,
        reasoningStreamed: this.reasoningStreamed,
        thoughtIsNote: this.notes.nextThoughtIsNote(this.streamMessageId),
        notes: this.notes,
      }),
    ]
    if (msg.type === 'assistant') events = this.withRequest(msg, events, subagent)
    else if (type === 'result' && !subagent) {
      const total = readingOf(events)
      if (total) {
        this.lastTokens = total
        this.resultTokens = total
        this.sinceResult = NO_TOKENS
      }
    }
    events = this.touch(events)
    if (!subagent) events = this.followTasks(msg.type === 'user' ? msg : undefined, events)
    if (subagent) return events
    events = this.followRetry(type, events)
    if (msg.type === 'assistant' && msg.error) {
      const text = events.flatMap((e) => (e.type === 'message_delta' ? [e.text] : [])).join('')
      events = events.filter((e) => e.type !== 'message_delta')
      if (text) this.held = { text, label: 'api-error', messageId: str(msg.message.id), ...(msg.error === 'authentication_failed' && !this.ownKey ? { signedOut: true as const } : {}) }
    }
    if (type === 'result' && this.held !== null) {
      const { text, label, messageId, signedOut } = this.held
      this.held = null
      const failed = events.some((e) => e.type === 'error')
      if (failed && signedOut) events = events.map((e) => (e.type === 'error' ? { ...e, error: { code: 'not_logged_in', message: NOT_LOGGED_IN.test(text) ? notSignedIn(CLAUDE_DESCRIPTOR) : text, retryable: false } } : e))
      else if (failed && label === 'refusal') events = events.map((e) => (e.type === 'error' ? { ...e, error: { ...e.error, message: text } } : e))
      else if (!failed) events = [{ type: 'notice', sessionId: this.sessionId, level: 'warning', text, from: 'Claude Code', label }, ...events]
      if (messageId) events = events.map((e) => (e.type === 'error' || e.type === 'notice' ? { ...e, messageId } : e))
    }
    if (msg.type === 'stream_event') {
      const e = msg.event
      if (e?.type === 'message_start') {
        events = [...this.releaseRequest(), ...events]
        this.streamMessageId = str(e.message?.id) || undefined
      } else if (e?.type === 'message_delta' && this.heldRequest?.id === this.streamMessageId) {
        events = [...events, ...this.releaseRequest(tokenCount(e.usage?.output_tokens))]
      }
    }
    if (type === 'result' || (type === 'system' && msg.subtype === 'compact_boundary')) events = [...this.releaseRequest(), ...events]
    const wholeId = msg.type === 'assistant' ? str(msg.message?.id) || undefined : undefined
    const messageId = type === 'stream_event' ? this.streamMessageId : wholeId
    if (messageId) events = events.map((e) => ((e.type === 'message_delta' || e.type === 'reasoning_delta') && !e.messageId ? { ...e, messageId } : e))
    events.push(
      ...this.goal.push(msg, {
        streamed: wholeId !== undefined && wholeId === this.streamMessageId,
        interrupted: type === 'result' && this.stopping,
      }),
    )
    if (type === 'stream_event' && events.some((e) => e.type === 'message_delta')) this.textStreamed = true
    if (type === 'stream_event' && events.some((e) => e.type === 'reasoning_delta' && !!e.text)) this.reasoningStreamed = true
    if (type === 'assistant' || type === 'result') {
      this.textStreamed = false
      this.reasoningStreamed = false
    }
    if (msg.type === 'result' && this.stopping) {
      this.stopping = false
      if (msg.subtype === 'error_during_execution') events = events.filter((e) => e.type !== 'error')
    }
    return events
  }

  get backgroundRunning(): boolean {
    return this.background.size > 0 || this.tasks.running
  }

  release(): NormalizedEvent[] {
    const out: NormalizedEvent[] = [...this.releaseRequest()]
    this.held = null
    out.push(...this.tasks.release('Ended with the session process', this.background))
    this.background.clear()
    return out
  }
}
