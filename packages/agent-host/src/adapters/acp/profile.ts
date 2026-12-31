import type { AdapterCapabilities, BackgroundTask, ModelOption, Question, QuestionAnswer, SessionGoal, TokenUsage, ToolDescriptor, UsageSnapshot } from '@cc/protocol'
import type { AgentSpawnSpec, CreateSessionOpts, DetectResult, LocalUsage, NpmCli, ToolSetupControl } from '../contract.js'
import type { AdapterSurface } from '../contract/surface.js'
import type { RetryLaterReason } from '../overloaded.js'
import type { UsageLimit } from '../usage-limit.js'
import type { UpdateRun } from '../self-update.js'
import type { McpCall } from '../tool-titles.js'
import type { RpcError } from './connection.js'
import { readUpdate, type ConfigOption, type OpenedSession, type PromptResult, type ReadUpdate, type ToolCallFields } from './wire.js'

export const ACP_CAPABILITIES: AdapterCapabilities = {
  approvals: true,
  contextUsage: 'exact',
  resume: true,
  autoTitle: true,
  attachments: ['image', 'file'],
  verbosities: [],
  exclusiveWriter: false,
  backgroundTasks: false,
  midTurnInput: false,
  toolDeferral: false,
  processModel: 'per-session',
  builtInSubagents: false,
  peerMessaging: false,
  sleep: false,
}

export type AcpProfile = {
  readonly descriptor: ToolDescriptor
  readonly capabilities: AdapterCapabilities
  readonly surface: AdapterSurface
  launch(opts: Omit<CreateSessionOpts, 'sessionId'>): Promise<(Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string> }) | null>
  detect(): Promise<DetectResult>
  readonly setup?: ToolSetupControl
  installedVersion(): Promise<string | null>
  update?(run: UpdateRun): Promise<string | null>
  readonly npm?: NpmCli
  listUsage?(): Promise<UsageSnapshot>
  readonly usageReadStartsAProcess?: true
  localUsage?(ask?: { settle?: boolean; seed?: LocalUsage }): Promise<LocalUsage>
  readonly takesCompactPoint?: true
  listModels?(): Promise<ModelOption[]>
  readonly shape?: AcpToolShape
}

export function readToolCall<T extends ToolCallFields>(shape: Pick<AcpToolShape, 'readCall'> | undefined, call: T): T {
  if (!shape?.readCall) return call
  return { ...call, ...shape.readCall(call), toolCallId: call.toolCallId }
}

export const readNotice = (shape: Pick<AcpToolShape, 'ownUpdate' | 'readChunk'> | undefined, method: string, params: unknown): ModelAnswer | ReadUpdate =>
  method === 'session/update' ? readUpdate(shape?.readChunk?.(params) ?? params) : (shape?.ownUpdate?.(params) ?? null)

export function launchedIn(launch: Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string> }, cwd: string): AgentSpawnSpec {
  return { command: launch.command, args: launch.args, cwd, env: { ...process.env, ...launch.env, PWD: cwd } }
}

export type TurnFailure = { reason: RetryLaterReason } | UsageLimit

export type LimitSaid = { words: string; limit: UsageLimit }

export type AcpQuestions = { callId: string; questions: Question[]; reply(answers: QuestionAnswer[] | null): unknown }

export type TurnLine = { conversation: string; how: 'started' | 'delivered' | 'ended'; at: number }

export type AgentTurn = { conversation: string | null; runs: string | null; ended?: string | null; how?: PromptResult | RpcError }

export type ModelAnswer = { sessionId: string; tokens: TokenUsage }

export type Steer = {
  meta(id: string): Readonly<Record<string, unknown>>
  read(method: string, params: unknown): string | null
  takeBack(sessionId: string | null, id: string): [method: string, params: unknown]
}

export type TaskNews = BackgroundTask & { text?: string }

export type AcpBackground = {
  readonly agentsOutliveTurn?: true
  news(method: string, params: unknown): { conversation: string; tasks: TaskNews[] } | null
  childOf(call: ToolCallFields): string | null
  stop(sessionId: string | null, task: BackgroundTask): [method: string, params: unknown]
}

export type AcpToolShape = {
  readCall?(call: ToolCallFields): Partial<ToolCallFields>
  readonly mcpCallOf?: (call: ToolCallFields) => McpCall | null
  childPrompt?(call: ToolCallFields): unknown
  childOfStep?(call: ToolCallFields): string | null
  readChunk?(params: unknown): unknown
  picturesOf?(call: ToolCallFields): string[]
  readonly joinedPromptTakesOver?: true
  readonly listPartial?: (page: unknown) => boolean
  failureOf?(err: RpcError): TurnFailure | null
  limitSaid?(text: string): LimitSaid | null
  readonly ownNotifications?: readonly string[]
  readonly acceptedRequests?: Readonly<Record<string, unknown>>
  readonly ownRequests?: Readonly<Record<string, string>>
  readonly clientCapabilities?: Readonly<Record<string, unknown>>
  questionsOf?(method: string, params: unknown): AcpQuestions | null
  withdrawnCall?(method: string, params: unknown): string | null
  agentTurn?(method: string, params: unknown): AgentTurn | null
  turnInLog?(line: string): TurnLine | null
  readonly ownTurnStop?: string
  ownUpdate?(params: unknown): ModelAnswer | ReadUpdate
  windows?(opened: OpenedSession): ReadonlyMap<string, number>
  readonly steer?: Steer
  readonly joinBy?: { method: string; took(answer: unknown): boolean }
  readonly background?: AcpBackground
  goalOf?(method: string, params: unknown): { conversation: string; goal: SessionGoal | null } | null
  readonly stopMeta?: Readonly<Record<string, unknown>>
  readonly supportsModelOption?: boolean
  readonly reportsFolder?: string
  onConfigOptions?(options: readonly ConfigOption[]): Promise<void> | void
  sessionMeta?(opts: CreateSessionOpts): Record<string, unknown> | undefined
}
