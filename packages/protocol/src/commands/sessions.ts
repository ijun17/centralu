import { z } from 'zod'
import {
  AppId,
  ApprovalDetail,
  BackgroundTask,
  Interruption,
  Question,
  SessionActivity,
  SessionGoal,
  SessionId,
  SessionState,
  TokenUsage,
  ToolName,
} from '../entities.js'
import { TurnBy } from '../turn-who.js'
import { machineField } from './machine-fields.js'

export const SessionKind = z.enum(['worker', 'orchestrator', 'coordinator', 'assistant'])
export type SessionKind = z.infer<typeof SessionKind>

export function isAssistantKind(kind: unknown): boolean {
  return kind === 'orchestrator' || kind === 'assistant'
}

export function importedSessionIds(
  sessions: Iterable<{ id: string; tool: string; importedFrom?: string | null; externalId?: string | null }>,
  tool: string,
): Map<string, string> {
  const known = new Map<string, string>()
  for (const s of sessions) {
    if (s.tool !== tool) continue
    for (const key of [s.importedFrom, s.externalId]) {
      if (key && !known.has(key)) known.set(key, s.id)
    }
  }
  return known
}

export function isAssistantOrCoordinator(kind: unknown): boolean {
  return isAssistantKind(kind) || kind === 'coordinator'
}

export const ASSISTANT_KIND = 'assistant' satisfies SessionKind

export const SessionInfo = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  kind: SessionKind.default('worker'),
  tool: ToolName,
  externalId: z.string().nullable(),
  name: z.string(),
  autoNamed: z.boolean(),
  state: SessionState,
  lastSeq: z.number().default(0),
  createdAt: z.number(),
  waitingSince: z.number().nullable().default(null),
  live: z.boolean().default(true),
  model: z.string().nullable().default(null),
  effort: z.string().nullable().default(null),
  verbosity: z.string().nullable().default(null),
  serviceTier: z.string().nullable().default(null),
  permissionPreset: z.string().optional(),
  importedFrom: z.string().nullable().default(null),
  worktree: z
    .object({
      path: z.string(),
      branch: z.string(),
      base: z.string().optional(),
    })
    .nullable()
    .default(null),
  folder: z.string().nullable().optional(),
  worktreeMerged: z.boolean().default(false),
  worktreePr: z
    .object({ number: z.number(), state: z.enum(['open', 'merged', 'closed']), url: z.string() })
    .nullable()
    .default(null),
  goal: SessionGoal.nullable().default(null),
  backgroundTasks: z.array(BackgroundTask).default([]),
  agentVersion: z.string().nullable().default(null),
  scopeSessionIds: z.array(z.string()).nullable().default(null),
  roleAppend: z.string().nullable().default(null),
  appId: AppId.nullable().default(null),
  parentSessionId: z.string().nullable().default(null),
  askedBy: z.string().nullable().optional(),
  forkedFrom: z.string().nullable().optional(),
  level: z.number().int().min(1).nullable().optional(),
  starred: z.boolean().optional(),
  startedFromHub: z.boolean().optional(),
  ...machineField,
  unreachable: z.boolean().optional(),
  pendingApproval: z.object({ requestId: z.string(), detail: ApprovalDetail }).nullable().default(null),
  interruption: Interruption.nullable().optional().catch(null),
  turnBy: TurnBy.nullable().optional().catch(null),
  lastError: z.string().nullable().optional().catch(null),
  pendingQuestions: z.array(z.object({ requestId: z.string(), questions: z.array(Question) })).default([]),
  activity: SessionActivity.nullable().default(null),
  limit: z
    .object({
      resumeAt: z.string().optional(),
      usedPercent: z.number().optional(),
      windowMins: z.number().optional(),
      credits: z.boolean().optional(),
    })
    .nullable()
    .default(null),
  usage: TokenUsage.nullable().default(null),
  context: z
    .object({
      used: z.number(),
      window: z.number(),
      exactness: z.enum(['exact', 'estimate']),
      capped: z.boolean().optional(),
      compactAt: z.number().optional(),
    })
    .nullable()
    .default(null),
})
export type SessionInfo = z.infer<typeof SessionInfo>

export const LiveStateFields = SessionInfo.pick({ state: true, waitingSince: true, pendingApproval: true, pendingQuestions: true, activity: true, limit: true, lastError: true })
export type LiveStateFields = z.infer<typeof LiveStateFields>

export const SettingsApplied = z.enum(['restarted', 'after_turn', 'saved'])
export type SettingsApplied = z.infer<typeof SettingsApplied>
export const UpdateSettingsResult = SessionInfo.extend({ applied: SettingsApplied.optional() })
export type UpdateSettingsResult = z.infer<typeof UpdateSettingsResult>

export const AUTO_FOR_OLDER_BUILDS = { permissionPreset: 'auto' } as const

export function sessionLiveDefaults(): Pick<
  SessionInfo,
  | 'pendingApproval'
  | 'pendingQuestions'
  | 'activity'
  | 'limit'
  | 'usage'
  | 'context'
  | 'worktreeMerged'
  | 'worktreePr'
  | 'goal'
  | 'backgroundTasks'
  | 'agentVersion'
> {
  return {
    pendingApproval: null,
    pendingQuestions: [],
    activity: null,
    limit: null,
    usage: null,
    context: null,
    worktreeMerged: false,
    worktreePr: null,
    goal: null,
    backgroundTasks: [],
    agentVersion: null,
    ...AUTO_FOR_OLDER_BUILDS,
  }
}

export const StoredMessage = z.object({
  sessionId: z.string(),
  seq: z.number(),
  role: z.enum(['user', 'assistant', 'system']),
  kind: z.enum(['text', 'tool_call', 'tool_result', 'approval', 'marker', 'image', 'reasoning', 'app_view']),
  payload: z.unknown(),
  ts: z.number(),
})
export type StoredMessage = z.infer<typeof StoredMessage>

export const SUBAGENT_STEPS_PAGE = 500

export const WorktreeChoice = z.enum(['delete', 'keep'])
export type WorktreeChoice = z.infer<typeof WorktreeChoice>

export const WorktreeEnd = z.object({
  ok: z.literal(true),
  folder: z.enum(['deleted', 'stayed']).optional().catch(undefined),
  reason: z.string().max(1000).optional().catch(undefined),
})

export const TrashedSession = z.object({
  id: SessionId,
  name: z.string(),
  tool: ToolName,
  project: z
    .object({ id: z.string(), name: z.string(), path: z.string().nullable(), exists: z.boolean() })
    .nullable(),
  deletedAt: z.number(),
  messages: z.number(),
  bytes: z.number(),
  conversationFile: z.enum(['remove', 'keep', 'none']),
  worktree: z.object({ path: z.string(), branch: z.string(), remove: z.boolean() }).nullable(),
  ...machineField,
})
export type TrashedSession = z.infer<typeof TrashedSession>

export const TrashedRun = z.object({
  runId: z.string(),
  app: z.object({
    id: z.string(),
    name: z.string(),
    projectId: z.string().nullable(),
    projectName: z.string().nullable(),
  }),
  sessionName: z.string(),
  tool: ToolName,
  status: z.string(),
  startedAt: z.number(),
  keptAt: z.number(),
  durationMs: z.number().nullable(),
  tokens: z.object({ input: z.number(), output: z.number() }).nullable(),
  requestPreview: z.string(),
  messages: z.number(),
  bytes: z.number(),
  ...machineField,
})
export type TrashedRun = z.infer<typeof TrashedRun>

export const SubagentStepsHeld = z.object({
  sessionId: SessionId,
  name: z.string(),
  tool: ToolName,
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  runs: z.number(),
  steps: z.number(),
  bytes: z.number(),
  ...machineField,
})
export type SubagentStepsHeld = z.infer<typeof SubagentStepsHeld>

export const TrashedSubagentSteps = SubagentStepsHeld.extend({ deletedAt: z.number() })
export type TrashedSubagentSteps = z.infer<typeof TrashedSubagentSteps>
