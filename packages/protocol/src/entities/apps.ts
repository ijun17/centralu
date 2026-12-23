import { z } from 'zod'
import { GitCommit } from './git.js'
import { GridSpan } from './grid.js'
import { AppId } from './ids.js'

export const MiniappStatus = z.enum([
  'invalid',
  'untrusted',
  'unconfirmed',
  'stopped',
  'starting',
  'running',
  'crashed',
  'failed',
])
export type MiniappStatus = z.infer<typeof MiniappStatus>

export const HookPoint = z.enum(['session.start', 'turn.start', 'compact'])
export type HookPoint = z.infer<typeof HookPoint>

export const AppUses = z.object({
  agent: z.union([z.boolean(), z.array(z.string())]).optional(),
  apps: z.array(z.string()).optional(),
  host: z.array(z.string()).optional(),
  background: z.string().optional(),
  notices: z.boolean().optional(),
  hooks: z.record(z.string(), z.string()).optional(),
})
export type AppUses = z.infer<typeof AppUses>

export const MiniappIcon = z.object({ mime: z.string(), data: z.string() })
export type MiniappIcon = z.infer<typeof MiniappIcon>

export const MiniappInfo = z.object({
  appId: AppId,
  projectId: z.string().nullable(),
  dir: z.string(),
  name: z.string().nullable(),
  version: z.string().nullable(),
  description: z.string().nullable(),
  home: z.string().nullable(),
  trusted: z.boolean(),
  status: MiniappStatus,
  error: z.string().nullable(),
  warnings: z.array(z.string()),
  codeStamp: z.string().optional(),
  lastErrorAt: z.number().optional(),
  secrets: z.array(z.object({ name: z.string(), set: z.boolean() })).optional(),
  secretsUnreadable: z
    .object({ movedTo: z.string().nullable(), at: z.number(), reason: z.string().optional() })
    .optional(),
  machine: z.string().nullable().optional(),
  imported: z.object({ source: z.string(), at: z.number(), confirmedAt: z.number().nullable() }).optional(),
  span: GridSpan.optional(),
  icon: MiniappIcon.optional(),
  off: z.boolean().optional(),
  usedIn: z.array(z.string()).optional(),
  root: z.boolean().optional(),
  uses: AppUses.optional(),
  busy: z.string().optional(),
})
export type MiniappInfo = z.infer<typeof MiniappInfo>

export const AppRun = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  appId: AppId,
  kind: z.enum(['tool', 'broker']),
  tool: z.string(),
  callerKind: z.enum(['view', 'session', 'app']),
  callerSessionId: z.string().nullable(),
  parentRunId: z.string().nullable(),
  status: z.enum(['running', 'ok', 'error', 'cancelled', 'rejected']),
  durationMs: z.number().nullable(),
  argsDigest: z.string(),
  argsSummary: z.string(),
  error: z.string().nullable(),
  createdAt: z.number(),
  sessionId: z.string().nullable(),
  tokens: z.object({ input: z.number(), output: z.number() }).nullable(),
  failure: z.object({ args: z.string(), result: z.string().nullable() }).nullable(),
  kept: z.boolean().optional(),
})
export type AppRun = z.infer<typeof AppRun>

export const AppPermission = z.object({
  capability: z.string(),
  text: z.string(),
  decision: z.enum(['allow', 'deny']),
  decidedAt: z.number(),
  current: z.boolean(),
})
export type AppPermission = z.infer<typeof AppPermission>

export const AgentUse = z.object({
  runs: z.number(),
  durationMs: z.number(),
  tokens: z.object({ input: z.number(), output: z.number() }).nullable(),
})
export type AgentUse = z.infer<typeof AgentUse>

export const AppUsage = z.object({ day: AgentUse, month: AgentUse })
export type AppUsage = z.infer<typeof AppUsage>

export const AppErrorBundle = z.object({
  kind: z.enum(['start', 'crash', 'tool']),
  at: z.number(),
  message: z.string(),
  stderr: z.array(z.string()),
  tool: z.string().nullable(),
  args: z.string().nullable(),
  runId: z.string().nullable(),
  denied: z
    .object({
      appId: AppId,
      projectId: z.string().nullable(),
      name: z.string(),
      capability: z.string(),
      text: z.string(),
    })
    .nullable()
    .default(null),
  text: z.string(),
})
export type AppErrorBundle = z.infer<typeof AppErrorBundle>

export const AppSnapshot = z.object({
  id: z.string(),
  at: z.number(),
  files: z.number(),
  bytes: z.number(),
  reason: z.string(),
  current: z.boolean(),
})
export type AppSnapshot = z.infer<typeof AppSnapshot>

export const AppVersions = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('snapshots'), snapshots: z.array(AppSnapshot) }),
  z.object({ kind: z.literal('git'), repo: z.boolean(), commits: z.array(GitCommit) }),
])
export type AppVersions = z.infer<typeof AppVersions>

export function usesLines(uses: AppUses): string[] {
  const out: string[] = []
  if (uses.agent === true) out.push('Run your default agent in a new session')
  else if (Array.isArray(uses.agent) && uses.agent.length)
    out.push(`Run your agent in a new session: ${uses.agent.join(', ')}`)
  if (uses.apps?.length) out.push(`Call other mini apps: ${uses.apps.join(', ')}`)
  if (uses.host?.length)
    out.push(`Read Centralu data: ${uses.host.map((name) => HOST_DATA_WORDS[name] ?? name).join('; ')}`)
  if (uses.background) out.push(`Keep running in the background while busy: ${uses.background}`)
  if (uses.notices) out.push('Post notices into the sessions that called it')
  for (const point of HookPoint.options) if (uses.hooks?.[point]) out.push(HOOK_WORDS[point])
  for (const point of Object.keys(uses.hooks ?? {}).sort()) if (!HookPoint.safeParse(point).success) out.push(`Be asked at a moment this Centralu does not know (${point})`)
  return out
}

export function appCanLines(lines: readonly string[]): string[] {
  if (!lines.length) return ['Asks for nothing beyond its own tools']
  return lines.map((l) => `Can ${l.charAt(0).toLowerCase()}${l.slice(1)}`)
}

const HOST_DATA_WORDS: Record<string, string> = {
  'sessions.list': "the names and states of its project's sessions (sessions.list)",
  'git.status': "its project's branch and changed files (git.status)",
}

const HOOK_WORDS: Record<HookPoint, string> = {
  'session.start': "Add text to a session's start, and refuse a start an agent asks for",
  'turn.start': 'Read each message to an agent, and add text to it',
  compact: 'Add text when a conversation is compacted',
}

export const SECRET_VALUE_MAX_CHARS = 16 * 1024

export const SECRET_VALUE_MIN_CHARS = 4

export function secretValueProblem(value: string): string | null {
  if (value.length === 0) return 'Enter a value, or clear the secret instead'
  if (value.length < SECRET_VALUE_MIN_CHARS) return `A secret needs at least ${SECRET_VALUE_MIN_CHARS} characters`
  if (value.length > SECRET_VALUE_MAX_CHARS) return `A secret can be at most ${SECRET_VALUE_MAX_CHARS} characters`
  if (value.includes('\0')) return 'A secret cannot contain a NUL character'
  return null
}
