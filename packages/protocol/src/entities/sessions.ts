import { z } from 'zod'
import { ToolName } from './ids.js'

export const SessionState = z.enum([
  'idle',
  'working',
  'waiting_approval',
  'waiting_input',
  'limited',
  'error',
])
export type SessionState = z.infer<typeof SessionState>

export const SessionActivity = z.enum(['compacting', 'reviewing', 'retrying'])

export const InterruptionReason = z
  .enum(['network', 'limit', 'sign_in', 'quit', 'shutdown', 'interrupted', 'reconnecting'])
  .catch('interrupted')
export type InterruptionReason = z.infer<typeof InterruptionReason>

export const SHUTDOWN_WORDS = 'the computer shut down, restarted or signed out'

export const CONTINUE_WORDS = 'Continue where you stopped. Check what already happened before repeating a step.'

export const Interruption = z.object({
  reason: InterruptionReason,
  at: z.number(),
  detail: z.string().optional(),
  autoContinue: z.object({ at: z.number().optional(), tries: z.number().int().min(0) }).optional(),
  gaveUpAfter: z.number().int().min(1).optional(),
  resetAt: z.number().optional(),
  seen: z.boolean().optional(),
  undelivered: z.boolean().optional(),
})
export type Interruption = z.infer<typeof Interruption>

export const SessionGoal = z.object({
  objective: z.string(),
  status: z.string(),
  iterations: z.number().optional(),
  reason: z.string().optional(),
  tokenBudget: z.number().nullable().optional(),
  tokensUsed: z.number().optional(),
})
export type SessionGoal = z.infer<typeof SessionGoal>
const GOAL_STATUS_WORDS: Record<string, string> = {
  active: 'active',
  paused: 'paused',
  blocked: 'blocked',
  usageLimited: 'usage limit reached',
  budgetLimited: 'token budget used up',
  complete: 'done',
}
export const goalStatusWords = (status: string): string => GOAL_STATUS_WORDS[status] ?? 'not running'
export type SessionActivity = z.infer<typeof SessionActivity>

export const BackgroundTaskKind = z.enum(['agent', 'shell', 'mcp', 'other'])
export type BackgroundTaskKind = z.infer<typeof BackgroundTaskKind>
export const BackgroundTaskStatus = z.enum(['running', 'completed', 'failed', 'stopped'])
export type BackgroundTaskStatus = z.infer<typeof BackgroundTaskStatus>
export const BackgroundTask = z.object({
  id: z.string(),
  kind: BackgroundTaskKind.catch('other'),
  description: z.string(),
  parentCallId: z.string().optional(),
  ambient: z.boolean().optional(),
  stopsWithTurn: z.boolean().optional(),
  stoppable: z.boolean().optional(),
  timer: z.boolean().optional(),
  status: BackgroundTaskStatus.catch('completed').default('running'),
  summary: z.string().optional(),
})
export type BackgroundTask = z.infer<typeof BackgroundTask>

export const BACKGROUND_ENDED_KEPT = 10

export function applyBackgroundTasks(
  prev: readonly BackgroundTask[],
  e: { live: readonly BackgroundTask[]; ended?: readonly BackgroundTask[]; clearEnded?: boolean },
): BackgroundTask[] {
  const live = e.live.map((t) => ({ ...t, status: 'running' as const }))
  const liveIds = new Set(live.map((t) => t.id))
  const fresh = (e.ended ?? []).filter((t) => !liveIds.has(t.id) && t.status !== 'running')
  const freshIds = new Set(fresh.map((t) => t.id))
  const newBurst = liveBackgroundTasks(live).length > 0 && liveBackgroundTasks(prev).length === 0
  const kept = e.clearEnded || newBurst
    ? []
    : prev.filter((t) => t.status !== 'running' && !liveIds.has(t.id) && !freshIds.has(t.id))
  return [...live, ...[...kept, ...fresh].slice(-BACKGROUND_ENDED_KEPT)]
}

export function liveBackgroundTasks(tasks: readonly BackgroundTask[]): BackgroundTask[] {
  return tasks.filter((t) => t.status === 'running' && !t.ambient)
}

export function workTasks(tasks: readonly BackgroundTask[]): BackgroundTask[] {
  return liveBackgroundTasks(tasks).filter((t) => !t.timer)
}

export const QuestionOption = z.object({
  label: z.string(),
  description: z.string().default(''),
})
export type QuestionOption = z.infer<typeof QuestionOption>

export const Question = z.object({
  question: z.string(),
  header: z.string().default(''),
  options: z.array(QuestionOption),
  multiSelect: z.boolean().default(false),
  choicesOnly: z.boolean().optional(),
})
export type Question = z.infer<typeof Question>

export const QuestionAnswer = z.object({
  question: z.string(),
  answers: z.array(z.string()),
})
export type QuestionAnswer = z.infer<typeof QuestionAnswer>

export const ToolSummary = z.object({
  tool: z.string(),
  title: z.string(),
  readOnly: z.boolean().optional(),
  paths: z.array(z.string()).default([]),
  centralu: z
    .object({
      tool: z.string(),
      app: z.string().optional(),
      label: z.string().optional(),
      sessionId: z.string().optional(),
    })
    .optional(),
})
export type ToolSummary = z.infer<typeof ToolSummary>

export const Attachment = z.object({
  kind: z.enum(['image', 'file']),
  path: z.string(),
  name: z.string(),
  mime: z.string().optional(),
  bytes: z.number().optional(),
})
export type Attachment = z.infer<typeof Attachment>

export const ExternalSession = z.object({
  externalId: z.string(),
  tool: ToolName,
  title: z.string(),
  updatedAt: z.number(),
  createdAt: z.number().nullable().default(null),
  branch: z.string().nullable().default(null),
  imported: z.boolean().default(false),
  importedAs: z.string().nullable().default(null),
})
export type ExternalSession = z.infer<typeof ExternalSession>

export const STARRED_REFUSAL = 'This session is starred. Unstar it to archive it.'
