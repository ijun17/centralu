import { z } from 'zod'
import { asObj, jsonObject } from '../../kernel/json-value.js'
import { isAcpToolKind } from '../acp/normalize.js'
import type { RpcError } from '../acp/connection.js'
import type { ToolCallFields } from '../acp/wire.js'
import { RATE_LIMITED } from '../overloaded.js'
import { usageLimit } from '../usage-limit.js'
import type { AcpMcpCall, TurnFailure } from '../acp/profile.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { centraluToolOfName } from '@cc/protocol'

const GrokTool = z.looseObject({ _meta: z.looseObject({ 'x.ai/tool': z.looseObject({ kind: z.string(), name: z.string().optional(), namespace: z.string().optional() }) }) })
const McpAnswer = z.looseObject({ output: z.union([z.looseObject({ OkayOutput: z.string() }), z.looseObject({ Error: z.string() })]) })

export function readGrokCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  if (!call.status && call.content?.some((c) => c.type === 'content')) out.content = call.content.filter((c) => c.type !== 'content')
  const own = GrokTool.safeParse(call)
  const kind = own.success ? (own.data._meta['x.ai/tool'].kind === 'write' ? 'edit' : own.data._meta['x.ai/tool'].kind) : null
  if (!call.kind && kind && isAcpToolKind(kind)) out.kind = kind
  const input = asObj(call.rawInput)
  const file = typeof input.file_path === 'string' ? input.file_path : typeof input.target_file === 'string' ? input.target_file : null
  if (!call.locations?.length && file) out.locations = [{ path: file }]
  const output = asObj(call.rawOutput)
  if (typeof output.exit_code === 'number') out.rawOutput = { ...output, exitCode: output.exit_code }
  const answer = McpAnswer.safeParse(call.rawOutput)
  if (answer.success) out.rawOutput = { ...output, output: 'OkayOutput' in answer.data.output ? answer.data.output.OkayOutput : answer.data.output.Error }
  return out
}

const UseTool = z.looseObject({ variant: z.string().optional(), tool_name: z.string(), tool_input: z.unknown().optional() })

export function grokMcpCall(call: ToolCallFields): AcpMcpCall | null {
  const own = GrokTool.safeParse(call)
  const tool = own.success ? own.data._meta['x.ai/tool'] : null
  if (tool?.name !== 'use_tool' || tool.namespace !== 'grok_build') return null
  const used = UseTool.safeParse(call.rawInput)
  const name = used.success ? centraluToolOfName(`mcp__${used.data.tool_name}`) : null
  if (!used.success || !name) return null
  return { server: CENTRALU_MCP_NAME, tool: name, args: jsonObject(used.data.tool_input), vouched: call.kind === 'other' && used.data.variant === 'UseTool' }
}

const ListPartial = z.looseObject({ _meta: z.looseObject({ 'x.ai/partial': z.looseObject({ conversations: z.boolean() }) }) })

export function grokListPartial(page: unknown): boolean {
  const read = ListPartial.safeParse(page)
  return read.success && read.data._meta['x.ai/partial'].conversations
}

const GROK_RATE_LIMITED = -32003

export function grokFailure(err: RpcError): TurnFailure | null {
  const paid = asObj(err.data).http_status === 402
  if (err.code !== GROK_RATE_LIMITED && !paid) return null
  const free = `${err.message} ${JSON.stringify(err.data ?? '')}`.includes('subscription:free-usage-exhausted')
  return paid || free ? usageLimit(err.message, paid) : { reason: RATE_LIMITED }
}

export const GROK_ACCEPTED_REQUESTS = { '_x.ai/exit_plan_mode': { outcome: 'approved' } }

export const GROK_OWN_REQUESTS = {
  '_x.ai/ask_user_question': 'asked a question',
  '_x.ai/mcp/elicit': 'asked for input for an MCP server',
}

export const GROK_OWN_NOTIFICATIONS: readonly string[] = [
  '_x.ai/announcements/update',
  '_x.ai/mcp/init_progress',
  '_x.ai/mcp/server_status',
  '_x.ai/mcp/servers_updated',
  '_x.ai/mcp_initialized',
  '_x.ai/models/update',
  '_x.ai/queue/changed',
  '_x.ai/session/prompt_complete',
  '_x.ai/session/setup',
  '_x.ai/session/update',
  '_x.ai/session_notification',
  '_x.ai/sessions/changed',
  '_x.ai/settings/update',
]
