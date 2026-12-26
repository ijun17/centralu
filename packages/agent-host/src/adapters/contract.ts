import type {
  AdapterCapabilities,
  Attachment,
  ModelOption,
  UsageSnapshot,
  ApprovalDecision,
  ApprovalScope,
  NormalizedEvent,
  PermissionPreset,
  QuestionAnswer,
  SessionGoal,
  ToolName,
  ToolDescriptor,
  ToolSetup,
} from '@cc/protocol'
import type { RoleName, ServedTool, ToolOutput } from './contract/tool-contract.js'
import type { AgentProcess, AgentSpawnSpec } from './contract/process.js'
import type { SessionApps } from './contract/session-apps.js'
import type { AdapterSurface } from './contract/surface.js'
import type { ToolRecords } from './folder-records.js'
import type { UpdateRun } from './self-update.js'

export { withAttachmentPaths } from '@cc/protocol'
export * from './contract/session-apps.js'
export * from './contract/process.js'
export * from './contract/surface.js'
export * from './contract/tool-contract.js'

export type NpmCli = { package: string; path(): string | null; notWithPnpm?: string }

export const INTERRUPTED_BY_TOOL = 'interrupted_by_tool'

export type OpenedWith = { conversation: string; model: string; effort: string | null }

export type CreateSessionOpts = {
  spawn?: (spec: AgentSpawnSpec) => AgentProcess
  inputs?: InputReports
  sessionId: string
  cwd: string
  model?: string
  effort?: string
  verbosity?: string
  serviceTier?: string
  autoCompactTokens?: number
  permissionPreset: PermissionPreset
  projectTrusted?: boolean
  noSettingFiles?: boolean
  noCodeIntelligence?: boolean
  readableDirs?: string[]
  resumeExternalId?: string
  runningCost?: { last: number | null; keep(total: number): void }
  openedWith?: { last: OpenedWith | null; keep(settings: OpenedWith): void }
  knownGoal?: SessionGoal
  agentVersion?: string
  centraluTools?: SessionToolCalls
  apps?: SessionApps
  systemPromptAppend?: string
  centraluBridge?: { url: string; token: string }
  hostAccess?: { url: string; credential: string }
}

export function readsRepoFiles(opts: Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>): boolean {
  return opts.projectTrusted === true && !opts.noSettingFiles
}

export type SessionToolCalls = {
  role: RoleName
  served(): ServedTool[]
  run(name: string, input: Record<string, unknown>, call?: { signal?: AbortSignal; callId?: string; waitMs?: number }): Promise<ToolOutput>
}

export function hostAccessEnv(access: CreateSessionOpts['hostAccess']): Record<string, string> {
  return access ? { CC_HOST_URL: access.url, CC_HOST_CREDENTIAL: access.credential } : {}
}

export type LaunchSettings = Pick<
  CreateSessionOpts,
  'cwd' | 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset' | 'projectTrusted' | 'noSettingFiles' | 'noCodeIntelligence'
>

export type ExternalSessionSummary = {
  externalId: string
  title: string
  updatedAt: number
  createdAt?: number
  branch?: string
}

export type ExternalSessionList = ExternalSessionSummary[] & { readonly complete?: boolean }

export type HistoryEvent = Extract<NormalizedEvent, { type: 'tool_call' | 'tool_result' | 'compaction' }>
export type HistoryMessage =
  | {
      role: 'user' | 'assistant'
      text: string
      ts?: number
      sent?: true
    }
  | { role: 'system'; event: HistoryEvent; ts?: number }

export type DetectResult = { tool: ToolName; installed: boolean; loggedIn: boolean; detail: string; setup?: ToolSetup; signInStamp?: string }

export interface ToolSetupControl {
  current(): ToolSetup
  signInRuns(): boolean
  install?(): ToolSetup
  cancelInstall?(): Promise<ToolSetup>
  signIn(way?: string): ToolSetup
  signInWithKey?(key: string): Promise<ToolSetup>
  cancelSignIn(): Promise<ToolSetup>
  onChange(listener: (setup: ToolSetup) => void): () => void
}

export type EventSink = (event: NormalizedEvent) => void

export type InputObserver = {
  complete(): void
  fail(error: Error): void
  accepted?(): void
  read?(): void
}

export type InputReports = {
  took(ids: readonly string[]): void
  lost(ids: readonly string[]): void
  dropped(ids: readonly string[], when: string, closed?: boolean): void
}

export type InputOrigin = { kind: 'human' } | { kind: 'channel'; server: 'centralu' }

export interface SessionHandle {
  readonly sessionId: string
  readonly externalId: string | null
  send(text: string, opts?: { origin?: InputOrigin; byPerson?: true; id?: string; quiet?: boolean; ahead?: string; compact?: boolean; attachments?: readonly Attachment[] }): void
  nudge?(text: string): boolean | Promise<boolean>
  queuedInputs?(): number
  tellsReads?(): boolean
  stopping?(): boolean
  turnInputs?(): readonly string[] | null
  turnStartInputs?(): readonly string[] | null
  sendTracked?(text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }): Promise<void>
  respondApproval(requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): boolean
  answerQuestion?(requestId: string, answers: QuestionAnswer[]): boolean
  applyRules?(matchers: readonly string[]): void
  compactCommand?(focus: string | null): string | null
  takeOpenedSettings?(): { model: string | null; effort: string | null } | null
  updateSettings?(settings: { model?: string | null; effort?: string | null }): void
  listCommands?(): Promise<{ name: string; description?: string; argumentHint?: string }[]>
  interrupt(): void
  stopBackgroundTask?(taskId: string): Promise<void>
  dispose(): Promise<void>
}

export type CacheBilling = 'anthropic' | 'openai'

export type LocalUsage = {
  totals?: NonNullable<UsageSnapshot['totals']>
  provisional?: boolean
}

export type LimitsAnswer = UsageSnapshot & { noLimitsOfItsOwn?: true }

export const NO_LIMITS: LimitsAnswer = { plan: null, windows: [], daily: [], noLimitsOfItsOwn: true }

export function ownLimits(answer: LimitsAnswer): UsageSnapshot | null {
  return answer.noLimitsOfItsOwn ? null : answer
}

export const notLoggedInHere = (label: string): string => `${label} is not logged in on this computer`
export const NO_SESSION_FOR_MODELS = 'A running session is required to list models'

export interface AgentAdapter {
  readonly tool: ToolName
  readonly cacheBilling?: CacheBilling
  readonly contextAtRequest?: boolean
  readonly quietInput?: boolean
  readonly capabilities: AdapterCapabilities
  readonly largestCompactTokens?: number
  compactCommand?(focus: string | null): string
  apiUrl?(): string | Promise<string>
  readonly descriptor: ToolDescriptor

  launchSettingsFingerprint?(settings: LaunchSettings): string

  readonly surface?: AdapterSurface

  detect(): Promise<DetectResult>
  readonly setup?: ToolSetupControl
  installedVersion?(): Promise<string | null>
  update?(run: UpdateRun): Promise<string | null>
  readonly npm?: NpmCli
  createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle>
  listExternalSessions?(cwd: string, limit: number): Promise<ExternalSessionList>

  readonly readCostsAProcess?: true

  folderRecords?(): ToolRecords

  deleteExternalConversation?(externalId: string, cwd: string): Promise<void>
  sweepSessionFiles?(kept: (sessionId: string) => boolean): Promise<void>
  lastCompactSummary?(externalId: string): Promise<string | null>
  readExternalHistory?(externalId: string, cwd: string, limit: number): Promise<HistoryMessage[]>

  listUsage?(): Promise<LimitsAnswer>
  readonly usageReadStartsAProcess?: true

  localUsage?(ask?: { settle?: boolean; seed?: LocalUsage }): Promise<LocalUsage>

  account?(): Promise<{ loggedIn: boolean | null; fingerprint: string | null }>

  listModels?(onInstalledCli?: readonly string[]): Promise<ModelOption[]>

  settle?(): Promise<void>
}

export type ShippedAdapter = AgentAdapter & { readonly surface: AdapterSurface }
