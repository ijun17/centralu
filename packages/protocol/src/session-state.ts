import type { LiveStateFields, SessionInfo } from './commands.js'
import { liveBackgroundTasks, workTasks, type BackgroundTask, type SessionState } from './entities.js'
import type { NormalizedEvent } from './events.js'

export function isWaiting(state: SessionState): boolean {
  return state === 'waiting_approval' || state === 'waiting_input' || state === 'error'
}

export function isInTurn(state: unknown): boolean {
  return state === 'working' || state === 'waiting_approval'
}

export function pausedOnBackground(s: { state: unknown; backgroundTasks?: readonly BackgroundTask[]; interruption?: unknown }): boolean {
  return (s.state === 'waiting_input' || s.state === 'idle') && !s.interruption && workTasks(s.backgroundTasks ?? []).length > 0
}

export type CardFacts = { state: unknown; pendingApproval?: unknown; pendingQuestions?: { readonly length: number } }

export function needsAnswer(s: CardFacts): boolean {
  return s.state === 'waiting_approval' || !!s.pendingApproval || (s.pendingQuestions?.length ?? 0) > 0
}

export function atRest(s: CardFacts & { backgroundTasks?: readonly BackgroundTask[] }): boolean {
  return busyWith(s) === null
}

export function busyNow(s: CardFacts & { live: boolean; backgroundTasks?: readonly BackgroundTask[] }): boolean {
  return s.live && !atRest(s)
}

export type BusyReason = 'approval' | 'question' | 'turn' | 'background'

export function busyWith(s: CardFacts & { backgroundTasks?: readonly BackgroundTask[] }): BusyReason | null {
  return cardOrTurn(s) ?? (liveBackgroundTasks(s.backgroundTasks ?? []).length > 0 ? 'background' : null)
}

export function cardOrTurn(s: CardFacts): Exclude<BusyReason, 'background'> | null {
  if (needsAnswer(s)) return (s.pendingQuestions?.length ?? 0) > 0 && !s.pendingApproval ? 'question' : 'approval'
  return isInTurn(s.state) ? 'turn' : null
}

export type AgentLook = 'waiting' | 'working' | 'paused' | 'stopped' | 'finished'

export function agentLook(s: CardFacts & { backgroundTasks?: readonly BackgroundTask[]; interruption?: unknown }): AgentLook {
  if (needsAnswer(s)) return 'waiting'
  if (isInTurn(s.state)) return 'working'
  if (pausedOnBackground(s)) return 'paused'
  if (s.state === 'error' || s.state === 'limited' || s.interruption) return 'stopped'
  return 'finished'
}

export function unheard<T extends { state?: unknown; backgroundTasks?: unknown }>(row: T): T {
  const working = row.state === 'working'
  const tasks = Array.isArray(row.backgroundTasks) && row.backgroundTasks.length > 0
  if (!working && !tasks) return row
  return { ...row, ...(working ? { state: 'idle' } : {}), ...(tasks ? { backgroundTasks: [] } : {}) }
}

const ALLOWED: Record<SessionState, readonly SessionState[]> = {
  idle: ['working', 'error'],
  working: ['waiting_approval', 'waiting_input', 'limited', 'error', 'idle'],
  waiting_approval: ['working', 'waiting_input', 'limited', 'error', 'idle'],
  waiting_input: ['working', 'error', 'idle'],
  limited: ['working', 'idle', 'error'],
  error: ['working', 'idle'],
}

export function canTransition(from: SessionState, to: SessionState): boolean {
  return from === to || (ALLOWED[from] ?? []).includes(to)
}

export function nextStateFor(event: NormalizedEvent): SessionState | null {
  switch (event.type) {
    case 'state_change':
      return event.state === 'unchanged' ? null : event.state
    case 'approval_request':
      return 'waiting_approval'
    case 'approval_resolved':
      return 'working'
    case 'question_request':
      return 'waiting_approval'
    case 'question_resolved':
      return 'working'
    case 'turn_complete':
      return 'waiting_input'
    case 'limit_reached':
      return 'limited'
    case 'error':
      return 'error'
    default:
      return null
  }
}

export type TransitionResult = {
  state: SessionState
  illegal: boolean
}

export function transition(from: SessionState, event: NormalizedEvent): TransitionResult {
  const to = nextStateFor(event)
  if (to === null) return { state: from, illegal: false }
  if (event.type === 'approval_request' || event.type === 'question_request')
    return { state: to, illegal: false }
  if (
    (event.type === 'approval_resolved' || event.type === 'question_resolved') &&
    from !== 'waiting_approval'
  ) {
    return { state: from, illegal: false }
  }
  if (event.type === 'limit_reached' && from === 'waiting_approval') return { state: from, illegal: false }
  if (!canTransition(from, to)) return { state: from, illegal: true }
  return { state: to, illegal: false }
}

export type SessionStateFacts = {
  state: SessionState
  waitingSince: number | null
  pendingApproval: { requestId: string } | null
  pendingQuestions: readonly { requestId: string }[]
}

export type SessionStateStep = {
  state: SessionState
  illegal: boolean
  changed: boolean
  waitingSince: number | null
  recovered: boolean
  cardsDead: boolean
}

export function stepSessionState(
  s: SessionStateFacts,
  event: NormalizedEvent,
  now: number,
): SessionStateStep {
  const { state, illegal } = otherCardOpen(s, event)
    ? { state: s.state, illegal: false }
    : transition(s.state, event)
  const changed = state !== s.state

  const waitingSince = isWaiting(state)
    ? isWaiting(s.state) && s.waitingSince != null
      ? s.waitingSince
      : now
    : null

  const recovered = !illegal && changed && (state === 'working' || state === 'idle')
  const cardsDead =
    !illegal &&
    changed &&
    (state === 'error' || recovered || (s.state === 'waiting_approval' && state === 'waiting_input'))
  return {
    state,
    illegal,
    changed,
    waitingSince: illegal ? s.waitingSince : waitingSince,
    recovered,
    cardsDead,
  }
}

export function applySessionState(m: LiveStateFields, e: NormalizedEvent, now: number): SessionStateStep {
  const step = stepSessionState(m, e, now)
  if (!step.illegal) {
    m.state = step.state
    m.waitingSince = step.waitingSince
    if (step.state !== 'working') m.activity = null
    if (step.recovered) {
      m.limit = null
      m.lastError = null
    }
    if (step.cardsDead) {
      m.pendingApproval = null
      m.pendingQuestions = []
    }
  }
  switch (e.type) {
    case 'approval_request':
      m.pendingApproval = { requestId: e.requestId, detail: e.detail }
      break
    case 'approval_resolved':
      if (m.pendingApproval?.requestId === e.requestId) m.pendingApproval = null
      break
    case 'question_request':
      m.pendingQuestions = [
        ...m.pendingQuestions.filter((q) => q.requestId !== e.requestId),
        { requestId: e.requestId, questions: e.questions },
      ]
      break
    case 'question_resolved':
      m.pendingQuestions = m.pendingQuestions.filter((q) => q.requestId !== e.requestId)
      break
    case 'activity':
      m.activity = e.activity
      break
    case 'error':
      m.lastError = failureExcerpt(e.error.message)
      break
    case 'limit_reached':
      m.limit = { resumeAt: e.resumeAt, usedPercent: e.usedPercent, windowMins: e.windowMins, ...(e.credits ? { credits: true } : {}) }
      break
  }
  return step
}

export type ContextReading = SessionInfo['context']

export function nextContext(context: ContextReading, e: NormalizedEvent): ContextReading {
  switch (e.type) {
    case 'context_update':
      return {
        used: e.used,
        window: e.window,
        exactness: e.exactness,
        ...(e.capped ? { capped: true } : {}),
        ...(e.compactAt !== undefined ? { compactAt: e.compactAt } : {}),
      }
    case 'conversation_reset':
      return null
    case 'compaction':
      if (e.failed || e.after === undefined || !context) return context
      return { ...context, used: e.after, exactness: 'estimate' }
    default:
      return context
  }
}

export type ContextShare = {
  fraction: number
  window: number
  capped: boolean
  compactAt: { tokens: number; fraction: number | null } | null
}

export function contextShare(context: ContextReading): ContextShare | null {
  if (!context || !(context.window > 0)) return null
  const capped = context.capped === true
  const compactAt =
    context.compactAt !== undefined && context.compactAt > 0
      ? { tokens: context.compactAt, fraction: capped ? null : context.compactAt / context.window }
      : null
  return { fraction: context.used / context.window, window: context.window, capped, compactAt }
}

export function blockedOnQuestion(
  s: Pick<SessionInfo, 'state' | 'pendingApproval' | 'pendingQuestions'>,
): boolean {
  return s.state === 'waiting_approval' && !s.pendingApproval && s.pendingQuestions.length > 0
}

function otherCardOpen(s: SessionStateFacts, event: NormalizedEvent): boolean {
  if (s.state !== 'waiting_approval') return false
  if (event.type === 'approval_resolved') {
    return (
      (s.pendingApproval !== null && s.pendingApproval.requestId !== event.requestId) ||
      s.pendingQuestions.length > 0
    )
  }
  if (event.type === 'question_resolved') {
    return s.pendingApproval !== null || s.pendingQuestions.some((q) => q.requestId !== event.requestId)
  }
  return false
}

export function failureSentence(message: string): string {
  return (message.split(/(?:^|[.\s])stderr:/)[0] ?? '').trim()
}

const FAILURE_LINE_MAX = 600

export const failureExcerpt = (message: string): string => failureSentence(message).slice(0, FAILURE_LINE_MAX)
