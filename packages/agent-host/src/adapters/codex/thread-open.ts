import { CLIENT_INFO, parseCliVersion } from '@cc/protocol'
import { agentTextOf } from '../contract/agent-text.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { conversationGone } from '../core/tool-process.js'
import { CODEX_DESCRIPTOR } from './descriptor.js'
import type { CreateSessionOpts, EventSink } from '../contract.js'
import type { CodexClient } from './client.js'
import { permissionOptionsFor, repoFilesConfig } from './launch-config.js'

export async function initializeAppServer(client: CodexClient, sessionId: string, emit: EventSink): Promise<void> {
  const init = await client.request<{ userAgent?: unknown }>('initialize', {
    clientInfo: CLIENT_INFO,
    capabilities: null,
  })
  client.notify('initialized')
  const ua = typeof init?.userAgent === 'string' ? init.userAgent : ''
  const version = parseCliVersion(ua.slice(ua.indexOf('/') + 1))
  if (version) emit({ type: 'agent_version', sessionId, version })
}

function autoCompactConfig(opts: Pick<CreateSessionOpts, 'autoCompactTokens'>): Record<string, number> {
  return opts.autoCompactTokens ? { model_auto_compact_token_limit: opts.autoCompactTokens } : {}
}

function threadConfig(opts: CreateSessionOpts, servers: Record<string, unknown>, workspaceConfig: Record<string, unknown>): Record<string, unknown> {
  return {
    model_reasoning_summary: 'auto',
    ...(opts.verbosity ? { model_verbosity: opts.verbosity } : {}),
    ...(opts.serviceTier ? { service_tier: opts.serviceTier } : {}),
    ...autoCompactConfig(opts),
    ...servers,
    ...repoFilesConfig(opts),
    ...workspaceConfig,
  }
}

export function resumeThreadParams(opts: CreateSessionOpts, servers: Record<string, unknown>, workspaceConfig: Record<string, unknown>): Record<string, unknown> {
  return {
    threadId: opts.resumeExternalId,
    cwd: opts.cwd,
    ...permissionOptionsFor(opts.permissionPreset),
    ...(opts.model ? { model: opts.model } : {}),
    excludeTurns: true,
    config: threadConfig(opts, servers, workspaceConfig),
  }
}

export const NO_ROLLOUT = /no rollout found/i

export function resumeFailure(err: unknown): unknown {
  const msg = (err as Error).message
  if (/active writer/i.test(msg)) {
    return rpcError('This conversation is already open elsewhere (codex in a terminal, another app, or a process left behind by an unclean shutdown)', 'conversation_locked')
  }
  if (NO_ROLLOUT.test(msg)) return conversationGone(CODEX_DESCRIPTOR.label)
  return err
}

export function startThreadParams(opts: CreateSessionOpts, servers: Record<string, unknown>, workspaceConfig: Record<string, unknown>): Record<string, unknown> {
  return {
    cwd: opts.cwd,
    ...permissionOptionsFor(opts.permissionPreset),
    model: opts.model,
    ...developerInstructions(opts),
    config: threadConfig(opts, servers, workspaceConfig),
  }
}

export const CODEX_SUBAGENT_TOOL = 'spawn_agent'

function developerInstructions(opts: CreateSessionOpts): { developerInstructions?: string } {
  const text = agentTextOf(opts, !!(opts.centraluTools && opts.centraluBridge))
  return text ? { developerInstructions: text } : {}
}
