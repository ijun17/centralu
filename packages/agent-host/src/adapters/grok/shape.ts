import { z } from 'zod'
import { asObj } from '../../kernel/json-value.js'
import { isAcpToolKind } from '../acp/normalize.js'
import type { RpcError } from '../acp/connection.js'
import type { ToolCallFields } from '../acp/wire.js'
import { centraluToolOfName } from '@cc/protocol'

const GrokTool = z.looseObject({ _meta: z.looseObject({ 'x.ai/tool': z.looseObject({ kind: z.string(), name: z.string().optional(), namespace: z.string().optional() }) }) })
/** An MCP tool's answer, or its error (`MCPOutputDetails` in its source: an error ends the call `failed`; none recorded) */
const McpAnswer = z.looseObject({ output: z.union([z.looseObject({ OkayOutput: z.string() }), z.looseObject({ Error: z.string() })]) })

/**
 * A Grok call in the shape the core reads (`AcpToolShape.readCall`), measured on 1.0.106: its first `tool_call` names the
 * kind only in its own `_meta` and its file only in its input (`file_path`, `target_file`), a command's result says
 * `exit_code`, and an MCP tool's answer is only in `output.OkayOutput` (`output.Error`), where the core reads ACP's `kind`, `locations`,
 * `exitCode` and a text `output`. The text of a call with no status yet is the model's description of a command it has
 * not run (`rawInput.description`), not its output, so it is dropped; a write's diff stays
 */
export function readGrokCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  if (!call.status && call.content?.some((c) => c.type === 'content')) out.content = call.content.filter((c) => c.type !== 'content')
  const own = GrokTool.safeParse(call)
  // Its `write` is ACP's `edit`, as its next update for the call says (1.0.106)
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

/** Grok calls an MCP tool through its own `use_tool` (measured on 1.0.106: asked as kind `other`, title `centralu__mail`) */
const UseTool = z.looseObject({ variant: z.literal('UseTool'), tool_name: z.string() })

/**
 * Which of Centralu's own tools a call is, or null: only Grok's own `use_tool` (its kind and `_meta` as recorded), by the
 * `<server>__<tool>` it names read as Claude's, since an input of that shape alone could come with any other call
 */
export function grokCentraluTool(call: ToolCallFields): string | null {
  const own = GrokTool.safeParse(call)
  const tool = own.success ? own.data._meta['x.ai/tool'] : null
  if (call.kind !== 'other' || tool?.name !== 'use_tool' || tool.namespace !== 'grok_build') return null
  const used = UseTool.safeParse(call.rawInput)
  return used.success ? centraluToolOfName(`mcp__${used.data.tool_name}`) : null
}

const ListPartial = z.looseObject({ _meta: z.looseObject({ 'x.ai/partial': z.looseObject({ conversations: z.boolean() }) }) })

/**
 * A list page Grok says left conversations out (`AcpToolShape.listPartial`): its `_meta["x.ai/partial"].conversations`,
 * which its own picker shows as a degraded list (its source, 1.0.106; `false` in every recording)
 */
export function grokListPartial(page: unknown): boolean {
  const read = ListPartial.safeParse(page)
  return read.success && read.data._meta['x.ai/partial'].conversations
}

/** What Grok refuses any request with while it is sent too often (`RATE_LIMITED_ERROR_CODE` in its source; seen live on the Free plan) */
export const GROK_RATE_LIMITED = -32003

/**
 * A -32003 that is the free plan's usage spent (`AcpToolShape.quotaSpent`), not the per-minute limit: Grok tells them
 * apart only by this code in the error's text (`is_free_usage_exhausted_error` in its source, sampling/error.rs)
 */
export function grokQuotaSpent(err: RpcError): boolean {
  return `${err.message} ${JSON.stringify(err.data ?? '')}`.includes('subscription:free-usage-exhausted')
}

/**
 * Grok's own notifications, left out (`AcpToolShape.ownNotifications`), as 1.0.106 sent them in its recordings: its TUI's
 * state (setup, queue, settings, models, announcements, MCP servers starting) and its own account of a turn
 * (`session_notification`: each response's token counts, a retry, a summary, the turn's end), not read
 */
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
