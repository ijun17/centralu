import { APP_CALL_TIMEOUT_MS } from '@cc/protocol'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { MiniappResources } from '../resources/port.js'
import { BROKER_KEEPALIVE_MS } from '../rules/broker-terms.js'
import type { HandoverOptions } from './handover.js'
import type { MiniappRef } from '../rules/ref.js'
import type { MiniappIdent, UsedIn } from '../used-in/port.js'
import type { RunLedger } from '../rules/runs.js'

export type MiniappCaller =
  | { kind: 'view'; instanceId?: string; sessionId?: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'app'; parentRunId: string }
  | { kind: 'hook'; sessionId: string | null }

export type MiniappRunStatus = 'ok' | 'error' | 'cancelled' | 'rejected'

export type MiniappCallOutcome = {
  runId: string
  status: MiniappRunStatus
  result: CallToolResult | null
  error: string | null
  durationMs: number
}

export type RuntimeTiming = {
  idleMs: number
  backoffBaseMs: number
  maxFailures: number
  stableMs: number
  graceMs: number
  probeTimeoutMs: number
  connectTimeoutMs: number
  startExitWaitMs: number
  callTimeoutMs: number
  logMaxBytes: number
  checkDrainMs: number
  reloadQuietMs: number
  brokerKeepaliveMs: number
  resumeBusyMs: number
}

export const DEFAULT_TIMING: RuntimeTiming = {
  idleMs: 5 * 60_000,
  backoffBaseMs: 1_000,
  maxFailures: 3,
  stableMs: 60_000,
  graceMs: 2_000,
  probeTimeoutMs: 10_000,
  connectTimeoutMs: 30_000,
  startExitWaitMs: 250,
  callTimeoutMs: APP_CALL_TIMEOUT_MS,
  logMaxBytes: 1024 * 1024,
  checkDrainMs: 30_000,
  reloadQuietMs: 2_000,
  brokerKeepaliveMs: BROKER_KEEPALIVE_MS,
  resumeBusyMs: 3_000,
}

export type MiniappHook = { miniapp: MiniappIdent; name: string; tool: string }

export type RuntimeDeps = {
  projects(): readonly { id: string; path: string; trusted: boolean }[]
  dataRoot: string
  resources?: Pick<MiniappResources, 'open'>
  reservedIds: readonly string[]
  watchFlushMs?: number
  timing?: Partial<RuntimeTiming>
  env?: NodeJS.ProcessEnv
  openViews?: () => readonly { app: MiniappRef }[]
  emitChanged?: (ref: MiniappRef, cause?: MiniappCaller | null) => void
  runs?: RunLedger
  emitRunsChanged?: (ref: MiniappRef) => void
  handover?: HandoverOptions
  usedIn?: Pick<UsedIn, 'projectsOf' | 'isOff' | 'forgetProject' | 'onChanged'>
  adoptedProjectOf?: (appId: string) => string | undefined
}
