import { randomBytes } from 'node:crypto'
import type { AdapterCapabilities, BackgroundTask, ModelOption, Question, QuestionAnswer, SessionGoal, TokenUsage, ToolDescriptor } from '@cc/protocol'
import type { AgentSpawnSpec, CreateSessionOpts, DetectResult, LimitsAnswer, LocalUsage, NpmCli, ToolSetupControl } from '../contract.js'
import type { AdapterSurface } from '../contract/surface.js'
import type { RetryLaterReason } from '../overloaded.js'
import type { UsageLimit } from '../usage-limit.js'
import type { UpdateRun } from '../self-update.js'
import type { McpCall } from '../tool-titles.js'
import type { RpcError } from './connection.js'
import { readUpdate, type ConfigOption, type OpenedSession, type PromptResult, type ReadUpdate, type RequestPermission, type ToolCallFields } from './wire.js'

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
  keepsRepoFilesOut: false,
}

export type AcpProfile = {
  readonly descriptor: ToolDescriptor
  readonly capabilities: AdapterCapabilities
  readonly surface: AdapterSurface
  launch(opts: CreateSessionOpts): Promise<(Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string>; signInWanted?: SignInWanted }) | null>
  detect(): Promise<DetectResult>
  readonly setup?: ToolSetupControl
  installedVersion(): Promise<string | null>
  update?(run: UpdateRun): Promise<string | null>
  readonly npm?: NpmCli
  listUsage?(): Promise<LimitsAnswer>
  readonly usageReadStartsAProcess?: true
  localUsage?(ask?: { settle?: boolean; seed?: LocalUsage }): Promise<LocalUsage>
  sweepSessionFiles?(kept: (sessionId: string) => boolean): Promise<void>
  readonly infersCompaction?: boolean
  readonly takesCompactPoint?: true
  listModels?(): Promise<ModelOption[]>
  readonly shape?: AcpToolShape
}

const LOOKUP_ID_PREFIX = 'lookup-'
export const isLookupId = (id: string): boolean => id.startsWith(LOOKUP_ID_PREFIX)
export const newLookupId = (): string => `${LOOKUP_ID_PREFIX}${randomBytes(6).toString('hex')}`

export function readToolCall<T extends ToolCallFields>(shape: Pick<AcpToolShape, 'readCall'> | undefined, call: T): T {
  if (!shape?.readCall) return call
  return { ...call, ...shape.readCall(call), toolCallId: call.toolCallId }
}

export const readNotice = (shape: Pick<AcpToolShape, 'ownUpdate'> | undefined, method: string, params: unknown): ModelAnswer | ReadUpdate =>
  method === 'session/update' ? readUpdate(params) : (shape?.ownUpdate?.(params) ?? null)

export function launchedIn(launch: Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string> }, cwd: string): AgentSpawnSpec {
  return { command: launch.command, args: launch.args, cwd, env: { ...process.env, ...launch.env, PWD: cwd } }
}

export type SignInWanted = {
  watch(wanted: () => void): void
  remove(): Promise<void>
}

export type TurnFailure = { reason: RetryLaterReason } | UsageLimit

export type Refusal = { words: string; limit: UsageLimit; resetLater?: () => Promise<string | undefined> }

export type AcpQuestions = { callId: string; questions: Question[]; reply(answers: QuestionAnswer[] | null): unknown }

export type AgentTurn = { conversation: string; runs: string | null; ended?: string; how?: PromptResult | RpcError }

export type ModelAnswer = { sessionId: string; tokens: TokenUsage }

export type Steer = {
  meta(id: string): Readonly<Record<string, unknown>>
  read(method: string, params: unknown): string | null
  takeBack(sessionId: string | null, id: string): [method: string, params: unknown]
}

export type TaskNews = BackgroundTask & { text?: string }

export type AcpBackground = {
  news(method: string, params: unknown): { conversation: string; tasks: TaskNews[] } | null
  childOf(call: ToolCallFields): string | null
  stop(sessionId: string | null, task: BackgroundTask): [method: string, params: unknown]
}

export type AcpToolShape = {
  readCall?(call: ToolCallFields): Partial<ToolCallFields>
  readonly mcpCallOf?: (call: ToolCallFields) => McpCall | null
  childPrompt?(call: ToolCallFields): unknown
  isQuestion?(req: RequestPermission): boolean
  readonly editRunsAsNewCall?: boolean
  readonly listPartial?: (page: unknown) => boolean
  failureOf?(err: RpcError): TurnFailure | null
  readonly ownNotifications?: readonly string[]
  readonly acceptedRequests?: Readonly<Record<string, unknown>>
  readonly ownRequests?: Readonly<Record<string, string>>
  questionsOf?(method: string, params: unknown): AcpQuestions | null
  withdrawnCall?(method: string, params: unknown): string | null
  agentTurn?(method: string, params: unknown): AgentTurn | null
  ownUpdate?(params: unknown): ModelAnswer | ReadUpdate
  windows?(opened: OpenedSession): ReadonlyMap<string, number>
  readonly steer?: Steer
  readonly background?: AcpBackground
  goalOf?(method: string, params: unknown): { conversation: string; goal: SessionGoal | null } | null
  readonly stopMeta?: Readonly<Record<string, unknown>>
  signedOut?(): Error
  stderrLine?(line: string): string | null
  refusalOf?(line: string, conversation: string): Refusal | null
  readonly supportsModelOption?: boolean
  readonly interruptForInput?: boolean
  readonly reportsFolder?: string
  onConfigOptions?(options: readonly ConfigOption[]): Promise<void> | void
  sessionMeta?(opts: CreateSessionOpts): Record<string, unknown> | undefined
}
