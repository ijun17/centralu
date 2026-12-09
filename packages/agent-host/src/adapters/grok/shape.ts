import { z } from 'zod'
import { asObj } from '../../kernel/json-value.js'
import { isAcpToolKind } from '../acp/normalize.js'
import type { ToolCallFields } from '../acp/wire.js'
import { centraluToolOfName } from '@cc/protocol'

const GrokTool = z.looseObject({ _meta: z.looseObject({ 'x.ai/tool': z.looseObject({ kind: z.string() }) }) })
const McpAnswer = z.looseObject({ output: z.looseObject({ OkayOutput: z.string() }) })

/**
 * A Grok call in the shape the core reads (`AcpToolShape.readCall`), measured on 1.0.106: its first `tool_call` names the
 * kind only in its own `_meta` and its file only in its input (`file_path`, `target_file`), a command's result says
 * `exit_code`, and an MCP tool's answer is only in `output.OkayOutput`, where the core reads ACP's `kind`, `locations`,
 * `exitCode` and a text `output`
 */
export function readGrokCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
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
  if (answer.success) out.rawOutput = { ...output, output: answer.data.output.OkayOutput }
  return out
}

/** Grok calls an MCP tool through its own `use_tool` (measured on 1.0.106: asked as kind `other`, title `centralu__mail`) */
const UseTool = z.looseObject({ variant: z.literal('UseTool'), tool_name: z.string() })

/** Which of Centralu's own tools a call is, by the `<server>__<tool>` Grok names in `use_tool` read as Claude's, or null */
export function grokCentraluTool(call: ToolCallFields): string | null {
  const used = UseTool.safeParse(call.rawInput)
  return used.success ? centraluToolOfName(`mcp__${used.data.tool_name}`) : null
}
