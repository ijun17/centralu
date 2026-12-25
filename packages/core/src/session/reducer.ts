import { applyBackgroundTasks, failureExcerpt, isInTurn, lossWithoutStop, nextContext, toolCallLine, unseenLoss } from '@cc/protocol/client'
import type {
  BackgroundTask,
  Interruption,
  ToolName,
  ApprovalDetail,
  NormalizedEvent,
  PermissionPreset,
  Question,
  SessionActivity,
  SessionGoal,
  SessionState,
  TokenUsage,
} from '@cc/protocol/client'
import { stepSessionState } from './state-machine.js'

export type SessionSummary = {
  id: string
  projectId: string | null
  kind: 'worker' | 'orchestrator' | 'coordinator' | 'assistant'
  tool: ToolName
  name: string
  autoNamed: boolean
  state: SessionState
  activity: SessionActivity | null
  waitingSince: number | null
  lastSeq: number
  live: boolean
  preview: string
  pendingApproval: { requestId: string; detail: ApprovalDetail } | null
  pendingQuestions: { requestId: string; questions: Question[] }[]
  usage: TokenUsage | null
  context: { used: number; window: number; exactness: 'exact' | 'estimate' } | null
  limit: { resumeAt?: string; usedPercent?: number; windowMins?: number; credits?: boolean } | null
  touchedPaths: string[]
  model: string | null
  effort: string | null
  verbosity: string | null
  serviceTier: string | null
  permissionPreset: PermissionPreset
  worktree: { path: string; branch: string } | null
  parentSessionId: string | null
  merged: boolean
  pr: { number: number; state: 'open' | 'merged' | 'closed'; url: string } | null
  goal: SessionGoal | null
  backgroundTasks: BackgroundTask[]
  agentVersion: string | null
  thinking: boolean
  plan: { text: string; status: 'pending' | 'inProgress' | 'completed' }[] | null
  startedFromHub?: boolean
  appId: string | null
  askedBy?: string | null
  machine?: string | null
  unreachable?: boolean
  interruption?: Interruption | null
  lostInTurn?: boolean
  starred?: boolean
  lastError?: string | null
}

export function initialSession(init: Pick<SessionSummary, 'id' | 'projectId' | 'name' | 'tool'> & Partial<SessionSummary>): SessionSummary {
  return {
    autoNamed: true, state: 'idle', activity: null, waitingSince: null, lastSeq: 0,
    live: true, preview: '', pendingApproval: null, pendingQuestions: [], usage: null, context: null,
    limit: null, touchedPaths: [], model: null, effort: null, verbosity: null, serviceTier: null,
    permissionPreset: 'ask', worktree: null, parentSessionId: null, merged: false, pr: null, goal: null, backgroundTasks: [], agentVersion: null, thinking: false, plan: null, kind: 'worker' as const,
    appId: null,
    ...init,
  }
}

const PREVIEW_MAX = 80
const truncate = (s: string) => (s.length > PREVIEW_MAX ? s.slice(0, PREVIEW_MAX) + '…' : s)

export const lossCame = (before: Pick<SessionSummary, 'interruption' | 'lostInTurn'>, now: Interruption | null | undefined): boolean =>
  unseenLoss(now) && (before.lostInTurn === true || !unseenLoss(before.interruption))

export function applyEvent(s: SessionSummary, event: NormalizedEvent, now: number): SessionSummary {
  const { state, illegal, changed: stateChanged, waitingSince, recovered, cardsDead } = stepSessionState(s, event, now)

  const activity = event.type === 'activity' ? event.activity : state === 'working' ? s.activity : null

  const thinking =
    state === 'working' &&
    (event.type === 'reasoning_delta' ||
      (s.thinking && event.type !== 'message_delta' && event.type !== 'tool_call' && event.type !== 'tool_result'))

  const plan =
    event.type === 'plan_update' ? event.steps
    : state === 'working' ? s.plan
    : null

  const next: SessionSummary = illegal
    ? { ...s }
    : {
        ...s, state, waitingSince, activity, thinking, plan,
        ...(recovered ? { limit: null, lastError: null } : {}),
        ...(stateChanged && state === 'working' ? { interruption: lossWithoutStop(s.interruption) } : {}),
        ...(s.lostInTurn && !isInTurn(state) ? { lostInTurn: false } : {}),
        ...(cardsDead ? { pendingApproval: null, pendingQuestions: [] } : {}),
      }

  switch (event.type) {
    case 'message_delta':
      return { ...next, preview: truncate((s.state === 'working' ? s.preview : '') + event.text) }
    case 'tool_call':
      return { ...next, preview: truncate(toolCallLine(event.summary)) }
    case 'question_request':
      return {
        ...next,
        pendingQuestions: [
          ...s.pendingQuestions.filter((q) => q.requestId !== event.requestId),
          { requestId: event.requestId, questions: event.questions },
        ],
      }
    case 'question_resolved':
      return { ...next, pendingQuestions: s.pendingQuestions.filter((q) => q.requestId !== event.requestId) }
    case 'approval_request':
      return { ...next, pendingApproval: { requestId: event.requestId, detail: event.detail } }
    case 'approval_resolved':
      return {
        ...next,
        pendingApproval: s.pendingApproval?.requestId === event.requestId ? null : s.pendingApproval,
      }
    case 'usage_update':
      return { ...next, usage: event.tokens }
    case 'context_update':
    case 'conversation_reset':
    case 'compaction':
      return { ...next, context: nextContext(s.context, event) }
    case 'limit_reached':
      return {
        ...next,
        limit: { resumeAt: event.resumeAt, usedPercent: event.usedPercent, windowMins: event.windowMins, ...(event.credits ? { credits: true } : {}) },
      }
    case 'worktree_merged':
      return { ...next, merged: true }
    case 'worktree_pr':
      return { ...next, pr: event.pr }
    case 'goal':
      return { ...next, goal: event.goal }
    case 'background_tasks':
      return { ...next, backgroundTasks: applyBackgroundTasks(s.backgroundTasks, event) }
    case 'agent_version':
      return { ...next, agentVersion: event.version }
    case 'interruption':
      return { ...next, interruption: event.interruption, lostInTurn: isInTurn(state) && lossCame(s, event.interruption) }
    case 'session_live':
      return { ...next, live: event.live }
    case 'session_title':
      if (event.auto !== false) return s.autoNamed ? { ...next, name: event.title } : next
      return { ...next, name: event.title, autoNamed: false }
    case 'files_touched':
      return { ...next, touchedPaths: [...new Set([...s.touchedPaths, ...event.paths])] }
    case 'error':
      return { ...next, lastError: failureExcerpt(event.error.message) }
    case 'turn_complete':
    case 'state_change':
      return next
    default:
      return next
  }
}

export function bumpSeq(s: SessionSummary, seq: number): SessionSummary {
  return seq > s.lastSeq ? { ...s, lastSeq: seq } : s
}

export function rename(s: SessionSummary, name: string): SessionSummary {
  return { ...s, name, autoNamed: false }
}
