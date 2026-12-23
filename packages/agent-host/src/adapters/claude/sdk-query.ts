import type { McpServerConfig, PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { hostAccessEnv } from '../contract.js'
import type { randomUUID } from 'node:crypto'
import type { AgentProcess, CreateSessionOpts, InputOrigin } from '../contract.js'
import type { LocalSpawnSpec } from '../local-process.js'
import { agentTextOf } from '../contract/agent-text.js'
import { withoutCrossSessionMessaging } from './cross-session.js'
import { probeIds } from './live-queries.js'
import type { ModelQuery } from './models.js'
import { settingSourcesFor } from './permissions.js'
import type { ClaudeMessage } from './json.js'
import type { ClaudeCards } from './session-cards.js'
import type { UsageQuery } from './usage.js'

export type ClaudeInput = { text: string; uuid: ReturnType<typeof randomUUID>; parentNote: boolean; origin?: InputOrigin; quiet?: boolean; ahead?: string; sentAs?: ReturnType<typeof randomUUID> }
export type QuietInput = ClaudeInput & { quiet: true; answeredBy?: string; goesWithIt?: true }

export type QueryHandle = AsyncIterable<ClaudeMessage> &
  UsageQuery &
  ModelQuery & {
    getContextUsage(): Promise<{ totalTokens?: number; maxTokens?: number; model?: string; autoCompactThreshold?: number } | undefined>
    interrupt(options?: { cancelQueued: boolean }): Promise<unknown>
    cancelAsyncMessage?(uuid: string): Promise<boolean>
    stopTask(taskId: string): Promise<void>
    supportedCommands(): Promise<{ name: string; description?: string; argumentHint?: string }[]>
    close(): void
    setMcpServers(servers: Record<string, McpServerConfig>): Promise<{ added: string[]; removed: string[]; errors: Record<string, string> }>
  }

export type ClaudeQueryInputs = {
  sessionId: string
  opts: CreateSessionOpts
  userSettings: boolean
  executablePath: string | undefined
  servers: Record<string, McpServerConfig>
  permissionOptions: { permissionMode: PermissionMode }
  codeIntelligence: { settings?: { enabledPlugins: Record<string, false> } }
  spawn: (o: LocalSpawnSpec) => AgentProcess
  canUseTool: (toolName: string, toolInput: Record<string, unknown>, options?: { signal?: AbortSignal; matchedAskRule?: unknown; decisionReason?: string }) => ReturnType<ClaudeCards['canUseTool']>
}

export const CLAUDE_AUTO_COMPACT_MIN = 100_000
export const CLAUDE_AUTO_COMPACT_MAX = 1_000_000
export const CLAUDE_AUTO_COMPACT_BUFFER = 33_000

export function compactPointOff(passed: number | undefined, reported: number, modelWindow: number | null): number | null {
  if (!passed || !(reported > 0)) return null
  const expected = passed - CLAUDE_AUTO_COMPACT_BUFFER
  if (Math.abs(reported - expected) <= 1_000) return null
  if (reported < expected && modelWindow !== null && modelWindow < passed) return null
  return expected
}

export function claudeCompactAt(opts: Pick<CreateSessionOpts, 'autoCompactTokens'>, threshold: number): number | undefined {
  return opts.autoCompactTokens !== undefined && threshold > 0 ? threshold : undefined
}

export function claudeAutoCompactWindow(tokens: number): number {
  return Math.min(CLAUDE_AUTO_COMPACT_MAX, Math.max(CLAUDE_AUTO_COMPACT_MIN, Math.round(tokens) + CLAUDE_AUTO_COMPACT_BUFFER))
}

export function flagSettings(opts: Pick<CreateSessionOpts, 'autoCompactTokens'>, codeIntelligence: ClaudeQueryInputs['codeIntelligence']): { settings?: Record<string, unknown> } {
  const settings = {
    ...codeIntelligence.settings,
    ...(opts.autoCompactTokens ? { autoCompactEnabled: true, autoCompactWindow: claudeAutoCompactWindow(opts.autoCompactTokens) } : {}),
  }
  return Object.keys(settings).length ? { settings } : {}
}

export function claudeQueryOptions({ sessionId, opts, userSettings, executablePath, servers, permissionOptions, codeIntelligence, spawn, canUseTool }: ClaudeQueryInputs) {
  const role = agentTextOf(opts)
  return withoutCrossSessionMessaging({
    env: { ...hostAccessEnv(opts.hostAccess), ...(process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS === undefined ? { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } : {}) },
    cwd: opts.cwd,
    model: opts.model,
    pathToClaudeCodeExecutable: executablePath,
    spawnClaudeCodeProcess: spawn as (o: LocalSpawnSpec) => never,
    effort: opts.effort as never,
    includePartialMessages: true,
    forwardSubagentText: true,
    extraArgs: { 'thinking-display': 'summarized' },
    ...(Object.keys(servers).length > 0 ? { mcpServers: servers } : {}),
    ...settingSourcesFor(opts, userSettings),
    ...(opts.readableDirs?.length ? { additionalDirectories: opts.readableDirs } : {}),
    ...(role ? { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: role } } : {}),
    ...permissionOptions,
    ...flagSettings(opts, codeIntelligence),
    ...(probeIds.has(sessionId) || !userSettings ? { strictMcpConfig: true } : {}),
    resume: opts.resumeExternalId,
    canUseTool,
  })
}
