import { z } from 'zod'
import { asObj } from '../../kernel/json-value.js'
import type { ToolCallFields } from '../acp/wire.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'

/** The ACP kinds Grok's own tool kind can be read as; its `write` is ACP's `edit`, as its next update says (1.0.106) */
const ACP_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch'])
const GrokTool = z.looseObject({ _meta: z.looseObject({ 'x.ai/tool': z.looseObject({ kind: z.string() }) }) })

/**
 * A Grok call in the shape the core reads (`AcpToolShape.readCall`), measured on 1.0.106: its first `tool_call` names the
 * kind only in its own `_meta` and its file only in its input (`file_path`, `target_file`), and a command's result says
 * `exit_code`, where the core reads ACP's `kind`, `locations` and `exitCode`
 */
export function readGrokCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  const own = GrokTool.safeParse(call)
  const kind = own.success ? (own.data._meta['x.ai/tool'].kind === 'write' ? 'edit' : own.data._meta['x.ai/tool'].kind) : null
  if (!call.kind && kind && ACP_KINDS.has(kind)) out.kind = kind
  const input = asObj(call.rawInput)
  const file = typeof input.file_path === 'string' ? input.file_path : typeof input.target_file === 'string' ? input.target_file : null
  if (!call.locations?.length && file) out.locations = [{ path: file }]
  const output = asObj(call.rawOutput)
  if (typeof output.exit_code === 'number') out.rawOutput = { ...output, exitCode: output.exit_code }
  return out
}

/** Grok calls an MCP tool through its own `use_tool` (measured on 1.0.106: asked as kind `other`, title `centralu__mail`) */
const UseTool = z.looseObject({ variant: z.literal('UseTool'), tool_name: z.string() })

/** Which of Centralu's own tools a call is, by the server and tool Grok names in `use_tool`, or null */
export function grokCentraluTool(call: ToolCallFields): string | null {
  const used = UseTool.safeParse(call.rawInput)
  const prefix = `${CENTRALU_MCP_NAME}__`
  return used.success && used.data.tool_name.startsWith(prefix) ? used.data.tool_name.slice(prefix.length) || null : null
}
