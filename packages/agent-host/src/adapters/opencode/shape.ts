import { z } from 'zod'
import type { BackgroundTask } from '@cc/protocol'
import { asObj, jsonObject } from '../../kernel/json-value.js'
import type { RpcError } from '../acp/connection.js'
import type { AcpBackground, TurnFailure, TurnLine } from '../acp/profile.js'
import { blockText, readUpdate, type ReadUpdate, type ToolCallFields } from '../acp/wire.js'
import { CENTRALU_MCP_NAME, MINIAPP_TOOL, OLD_MINIAPP_TOOL } from '../contract/tool-contract.js'
import { RATE_LIMITED } from '../overloaded.js'
import type { McpCall } from '../tool-titles.js'
import { usageLimit } from '../usage-limit.js'

export function readOpenCodeCall(call: ToolCallFields): Partial<ToolCallFields> {
  const { agent, description } = asObj(call.rawInput)
  if (agent && typeof description === 'string') return { kind: 'agent', title: description }
  const raw = asObj(call.rawOutput)
  const metadata = asObj(raw.metadata)
  return 'exit' in metadata ? { rawOutput: { ...raw, success: metadata.exit === 0 } } : {}
}

const OWN_TITLES = new Map(['mail', 'sessions', MINIAPP_TOOL, OLD_MINIAPP_TOOL, 'centralu'].map((tool) => [`${CENTRALU_MCP_NAME}_${tool}`, tool]))

export function openCodeMcpCall(call: ToolCallFields): McpCall | null {
  const tool = call.kind === 'other' ? OWN_TITLES.get(call.title ?? '') : undefined
  return tool ? { server: CENTRALU_MCP_NAME, tool, args: jsonObject(call.rawInput) } : null
}

const LIMIT = /^provider\.(?:quota|go-active|(?!rate-).+-limit)$/

export function openCodeFailure(err: RpcError): TurnFailure | null {
  const { errorName, status, retryAfterMs } = asObj(err.data)
  if (errorName === 'provider.rate-limit') return { reason: RATE_LIMITED }
  if (typeof errorName !== 'string' || !LIMIT.test(errorName)) return null
  return typeof retryAfterMs === 'number' ? { reason: 'usage_limit', resumeAt: new Date(Date.now() + retryAfterMs).toISOString() } : usageLimit(err.message, status === 402)
}

export const OPENCODE_JOIN = { method: '_session/steering', took: (answer: unknown) => asObj(answer).outcome === 'injected' }

export function openCodeTurn(line: string): TurnLine | null {
  const [, conversation, how, at] = /^centralu-turn (\S+) ([a-z]+) (\d+)$/.exec(line.trim()) ?? []
  if (!conversation) return null
  return { conversation, how: how === 'started' || how === 'delivered' ? how : 'ended', at: Number(at) }
}

const CHILD_UPDATE = 'opencode/session/child_update'

export const OPENCODE_CLIENT = { _meta: { 'opencode/child-session-updates': true } }
export const OPENCODE_OWN_NOTIFICATIONS: readonly string[] = [CHILD_UPDATE]

export function openCodeChildPrompt(call: ToolCallFields): unknown {
  return call.kind === 'agent' ? asObj(call.rawInput).prompt : null
}

const ENDED: Partial<Record<string, BackgroundTask['status']>> = { completed: 'completed', failed: 'failed', interrupted: 'stopped' }
const ChildUpdate = z.object({ childSessionId: z.string(), title: z.string().catch(''), type: z.literal('update'), update: z.looseObject({ title: z.string().optional() }) })
const ChildStatus = z.object({ rootSessionId: z.string(), childSessionId: z.string(), type: z.literal('status'), status: z.string(), error: z.object({ message: z.string() }).optional().catch(undefined) })

export function openCodeUpdate(params: unknown): ReadUpdate {
  const read = ChildUpdate.safeParse(params).data
  if (!read) return null
  const { childSessionId: sessionId, title, update } = read
  const own = `${title}: `
  return readUpdate({ sessionId, update: { ...update, ...(update.title?.startsWith(own) ? { title: update.title.slice(own.length) } : {}) } })
}

export const OPENCODE_BACKGROUND: AcpBackground = {
  agentsOutliveTurn: true,
  news(method, params) {
    const read = method === CHILD_UPDATE ? ChildStatus.safeParse(params).data : null
    const status = ENDED[read?.status ?? '']
    return read && status ? { conversation: read.rootSessionId, tasks: [{ id: read.childSessionId, kind: 'agent', description: '', status, text: read.error?.message ?? '' }] } : null
  },
  childOf: (call) => /\(sessionID: (\S+)\)/.exec(call.content?.map((c) => blockText(c.content)).join('') ?? '')?.[1] ?? null,
  stop: (_conversation, { id }) => ['session/close', { sessionId: id }],
}
