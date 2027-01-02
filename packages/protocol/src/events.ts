import { z } from 'zod'
import {
  AgentVersions,
  AppId,
  ApprovalDecision,
  BackgroundTask,
  Attachment,
  ApprovalDetail,
  ProtocolError,
  Question,
  RequestInput,
  SessionActivity,
  SessionGoal,
  Interruption,
  SessionState,
  TokenUsage,
  ToolName,
  ToolSetup,
  ToolSummary,
  UpdateStatus,
  HostRequest,
  HostRequestOutcome,
  MailParty,
} from './entities.js'
import { MachineInfo } from './machines.js'
import { HostHandover } from './host-logon.js'
import { TurnWho } from './turn-who.js'

const base = { sessionId: z.string() }

const enumOf = <const T extends readonly string[]>(values: T) => z.enum(values)
type EventEnum<T extends readonly string[]> = z.ZodCatch<ReturnType<typeof enumOf<T>>>
type OptionalEventEnum<T extends readonly string[]> = z.ZodCatch<z.ZodOptional<ReturnType<typeof enumOf<T>>>>

export function eventEnum<const T extends readonly string[]>(values: T, fallback: T[number]): EventEnum<T>
export function eventEnum<const T extends readonly string[]>(values: T, fallback: undefined): OptionalEventEnum<T>
export function eventEnum<const T extends readonly string[]>(values: T, fallback: T[number] | undefined): EventEnum<T> | OptionalEventEnum<T> {
  return fallback === undefined ? enumOf(values).optional().catch(undefined) : enumOf(values).catch(fallback)
}

const endsTurn = { turn: TurnWho.optional() }

const appScoped = { sessionId: z.string().optional() }

const persistedSeq = { seq: z.number().optional() }

export const APP_VIEWS_LIVE_PER_SESSION = 3

export const STOP_NOT_CONFIRMED_LABEL = 'stop not confirmed'
export const BACKGROUND_TASK_LABEL = 'background task'
export const UPDATE_LABEL = 'update'
export const AGENT_UPDATE_LABEL = 'agent update'
export const SIGN_IN_REFRESH_LABEL = 'sign-in refresh'
export const DEPRECATION_LABEL = 'deprecation'
export const COMPACT_LABELS = {
  stepAfter: 'next step after compaction',
  refused: 'nothing compacted',
  refusedStepLost: 'nothing compacted, next step not sent',
  stepNotSent: 'next step not sent',
  wentOnAfterRestart: 'went on after a restart',
  restarted: 'restart during a compaction',
  contextFilling: 'context filling up',
} as const

export const MailDelivered = z.object({ messageId: z.string() })
export type MailDelivered = z.infer<typeof MailDelivered>

export const AppChangeCause = z.looseObject({ kind: z.string(), instanceId: z.string().optional() })
export type AppChangeCause = z.infer<typeof AppChangeCause>

const MessageId = { messageId: z.string().optional() }

const StreamedText = { storedTextLength: z.number().optional() }

const MessageDelta = z.object({
  ...base,
  ...persistedSeq,
  type: z.literal('message_delta'),
  role: eventEnum(['assistant'], 'assistant'),
  text: z.string(),
  ...StreamedText,
  ...MessageId,
})

const ReasoningDelta = z.object({
  ...base,
  ...persistedSeq,
  type: z.literal('reasoning_delta'),
  text: z.string().optional(),
  estTokens: z.number().optional(),
  ...StreamedText,
  ...MessageId,
})

const ToolCall = z.object({
  ...base,
  ...persistedSeq,
  type: z.literal('tool_call'),
  callId: z.string(),
  summary: ToolSummary,
  input: z.unknown().optional(),
})

const ToolResult = z.object({
  ...base,
  ...persistedSeq,
  type: z.literal('tool_result'),
  callId: z.string(),
  ok: z.boolean(),
  summary: z.string().default(''),
  output: z.string().optional(),
  cut: z.literal(true).optional(),
})

export const SubagentStep = z.discriminatedUnion('type', [MessageDelta, ReasoningDelta, ToolCall, ToolResult])
export type SubagentStep = z.infer<typeof SubagentStep>

const SUBAGENT_LAUNCH_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task', 'spawnAgent'])
export const launchesSubagent = (tool: string): boolean => SUBAGENT_LAUNCH_TOOLS.has(tool)

const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell'])
export const runsShell = (tool: string): boolean => SHELL_TOOLS.has(tool)

export const NormalizedEvent = z.discriminatedUnion('type', [
  MessageDelta,
  ReasoningDelta,
  z.object({
    ...base,
    type: z.literal('plan_update'),
    steps: z.array(z.object({ text: z.string(), status: eventEnum(['pending', 'inProgress', 'completed'], 'pending') })),
  }),
  z.object({ ...base, type: z.literal('tool_output_delta'), callId: z.string(), text: z.string() }),
  z.object({
    ...base,
    type: z.literal('subagent_event'),
    parentCallId: z.string(),
    step: SubagentStep,
    stepSeq: z.number().optional(),
  }),
  z.object({
    ...base,
    type: z.literal('user_message'),
    seq: z.number(),
    text: z.string(),
    from: z.object({ sessionId: z.string(), name: z.string() }).optional(),
    fromApp: z.object({ appId: z.string(), projectId: z.string().nullable(), name: z.string() }).optional(),
    fromScript: z.object({ credential: z.string() }).optional(),
    attachments: z.array(Attachment).optional(),
    inputId: z.string().optional(),
  }),
  ToolCall,
  ToolResult,
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('miniapp_view'),
    callId: z.string(),
    appId: AppId,
    projectId: z.string().nullable(),
    tool: z.string(),
    phase: z.enum(['open', 'result', 'cancelled', 'rejected', 'closed']),
    instanceId: z.string().optional(),
    toolInput: z.record(z.string(), z.unknown()).optional(),
    toolResult: z.looseObject({ content: z.array(z.unknown()) }).optional(),
    reason: z.string().optional(),
    kept: z.boolean().optional(),
  }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('approval_request'),
    requestId: z.string(),
    detail: ApprovalDetail,
  }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('approval_resolved'),
    requestId: z.string(),
    decision: ApprovalDecision,
  }),
  z.object({
    ...base,
    type: z.literal('question_request'),
    requestId: z.string(),
    questions: z.array(Question),
  }),
  z.object({ ...base, type: z.literal('question_resolved'), requestId: z.string() }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('message_image'),
    mime: z.string(),
    data: z.string(),
    path: z.string().optional(),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({ ...base, ...endsTurn, type: z.literal('turn_complete'), output: z.unknown().optional() }),
  z.object({ ...base, type: z.literal('interruption'), interruption: Interruption.nullable() }),
  z.object({
    ...base,
    ...endsTurn,
    type: z.literal('state_change'),
    state: eventEnum([...SessionState.options, 'unchanged'], 'unchanged'),
    reason: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal('session_live'),
    live: z.boolean(),
    reason: eventEnum(['asleep', 'restart_failed', 'crashed'], undefined),
  }),
  z.object({
    ...base,
    type: z.literal('usage_update'),
    tokens: TokenUsage,
    request: RequestInput.optional(),
  }),
  z.object({
    ...base,
    type: z.literal('context_update'),
    used: z.number(),
    window: z.number(),
    exactness: eventEnum(['exact', 'estimate'], 'estimate'),
    model: z.string().optional(),
    capped: z.boolean().optional(),
    compactAt: z.number().optional(),
  }),
  z.object({
    ...base,
    ...endsTurn,
    type: z.literal('limit_reached'),
    resumeAt: z.string().optional(),
    usedPercent: z.number().optional(),
    windowMins: z.number().optional(),
    credits: z.boolean().optional(),
  }),
  z.object({ ...base, type: z.literal('session_title'), title: z.string(), auto: z.boolean().default(true) }),
  z.object({ ...base, type: z.literal('session_starred'), starred: z.boolean() }),
  z.object({ ...base, type: z.literal('files_touched'), paths: z.array(z.string()) }),
  z.object({ ...base, type: z.literal('activity'), activity: SessionActivity.nullable() }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('compaction'),
    id: z.string().optional(),
    failed: z.boolean().default(false),
    reason: z.string().optional(),
    before: z.number().optional(),
    after: z.number().optional(),
    trigger: eventEnum(['manual', 'auto'], undefined),
  }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('conversation_reset'),
    trigger: z.string().optional(),
  }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('notice'),
    messageId: z.string().optional(),
    level: eventEnum(['info', 'warning', 'error'], 'info'),
    text: z.string(),
    oncePerSession: z.boolean().optional(),
    from: z.string().optional(),
    label: z.string().optional(),
    audience: eventEnum(['you', 'centralu'], undefined),
    summary: z.string().optional(),
    items: z.array(z.string()).optional(),
    hint: z.string().optional(),
    mail: z.array(MailDelivered).optional().catch(undefined),
    sent: z.boolean().optional().catch(undefined),
    undelivered: z.array(z.string()).optional().catch(undefined),
    closed: z.boolean().optional().catch(undefined),
  }),
  z.object({
    ...base,
    ...persistedSeq,
    type: z.literal('handoff'),
    from: z.string(),
    note: z.string().optional(),
    fromSessionId: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal('settings_changed'),
    model: z.string().nullable(),
    effort: z.string().nullable(),
    verbosity: z.string().nullable(),
    serviceTier: z.string().nullable().optional(),
    permissionPreset: z.string().optional(),
    by: eventEnum(['tool', 'assistant'], 'tool').optional(),
    person: z.boolean().optional(),
    bySession: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal('history_synced'), added: z.number() }),
  z.object({ ...base, type: z.literal('session_deleted') }),
  z.object({ ...base, type: z.literal('session_created'), session: z.unknown() }),
  z.object({ ...base, type: z.literal('session_handed_off'), to: z.string() }),
  z.object({
    ...base,
    type: z.literal('session_owner'),
    askedBy: z.string().nullable(),
    parentSessionId: z.string().nullable(),
  }),
  z.object({ ...base, type: z.literal('worktree_merged') }),
  z.object({
    ...base,
    type: z.literal('worktree_pr'),
    pr: z.object({ number: z.number(), state: eventEnum(['open', 'merged', 'closed'], 'open'), url: z.string() }),
  }),
  z.object({ ...base, type: z.literal('goal'), goal: SessionGoal.nullable() }),
  z.object({
    ...base,
    type: z.literal('background_tasks'),
    live: z.array(BackgroundTask),
    ended: z.array(BackgroundTask).optional(),
    clearEnded: z.boolean().optional(),
    snapshot: z.boolean().optional(),
  }),
  z.object({ ...base, type: z.literal('agent_version'), version: z.string() }),
  z.object({ ...appScoped, type: z.literal('agent_versions'), status: AgentVersions }),
  z.object({ ...appScoped, type: z.literal('tool_setup'), tool: ToolName, setup: ToolSetup }),
  z.object({ ...appScoped, type: z.literal('update_status'), status: UpdateStatus }),
  z.object({
    ...appScoped,
    type: z.literal('mail_changed'),
    toPerson: z.boolean().default(false),
    arrived: z.object({ messageId: z.string(), from: MailParty, needsReply: z.boolean(), preview: z.string() }).optional(),
    chain: z.string().optional(),
  }),
  z.object({ ...appScoped, type: z.literal('update_apply_request'), requestId: z.string() }),
  z.object({
    ...appScoped,
    type: z.literal('update_apply_go'),
    requestId: z.string(),
    ticket: z.string(),
    unasked: z.boolean().optional(),
  }),
  z.object({
    ...appScoped,
    type: z.literal('miniapp_state_changed'),
    appId: AppId,
    projectId: z.string().nullable(),
    cause: AppChangeCause.optional(),
  }),
  z.object({
    ...appScoped,
    type: z.literal('miniapp_runs_changed'),
    appId: AppId,
    projectId: z.string().nullable(),
  }),
  z.object({ ...appScoped, type: z.literal('miniapps_changed') }),
  z.object({ ...appScoped, type: z.literal('pages_changed') }),
  z.object({ ...appScoped, type: z.literal('page_question'), requestId: z.string(), name: z.string() }),
  z.object({ ...appScoped, type: z.literal('reports_changed') }),
  z.object({ ...appScoped, type: z.literal('schedules_changed') }),
  z.object({ ...appScoped, type: z.literal('programs_changed') }),
  z.object({ ...appScoped, type: z.literal('agents_changed') }),
  z.object({ ...appScoped, type: z.literal('prefs_changed') }),
  z.object({ ...appScoped, type: z.literal('grid_changed') }),
  z.object({ ...appScoped, type: z.literal('host_request'), request: HostRequest }),
  z.object({
    ...appScoped,
    type: z.literal('host_request_resolved'),
    requestId: z.string(),
    outcome: HostRequestOutcome,
  }),
  z.object({ ...appScoped, type: z.literal('assistant_proposals_changed') }),
  z.object({ ...appScoped, type: z.literal('projects_changed'), added: z.string().optional() }),
  z.object({ ...appScoped, type: z.literal('machine_status'), machine: MachineInfo }),
  z.object({ ...appScoped, type: z.literal('host_handover'), handover: HostHandover.nullable() }),
  z.object({
    ...appScoped,
    type: z.literal('host_credential_used'),
    credential: z.object({
      id: z.string().max(16),
      label: z.string().max(80),
      created: z.number(),
      replaced: z.boolean().catch(false).default(false),
      nonce: z.string().min(8).max(64).optional(),
      check: z.string().max(64).optional(),
      publicKey: z.string().max(64).optional(),
    }),
  }),
  z.object({ ...appScoped, type: z.literal('machine_resync'), machineId: z.string() }),
  z.object({ ...appScoped, type: z.literal('fs_changed'), projectId: z.string(), dirs: z.array(z.string()) }),
  z.object({ ...appScoped, ...persistedSeq, ...endsTurn, type: z.literal('error'), messageId: z.string().optional(), error: ProtocolError }),
])
export type NormalizedEvent = z.infer<typeof NormalizedEvent>

export type NormalizedEventType = NormalizedEvent['type']

export function parseEventLenient(raw: unknown): NormalizedEvent | null {
  const r = NormalizedEvent.safeParse(raw)
  return r.success ? r.data : null
}

export function withoutToolRecord(e: NormalizedEvent): NormalizedEvent {
  if (e.type === 'subagent_event') {
    const step = withoutStepRecord(e.step)
    return step === e.step ? e : { ...e, step }
  }
  if (e.type === 'tool_call' || e.type === 'tool_result') return withoutStepRecord(e)
  return e
}

function withoutStepRecord(step: SubagentStep): SubagentStep {
  if (step.type === 'tool_call' && 'input' in step) {
    const { input: _input, ...card } = step
    return card
  }
  if (step.type === 'tool_result' && 'output' in step) {
    const { output: _output, ...card } = step
    return card
  }
  return step
}
