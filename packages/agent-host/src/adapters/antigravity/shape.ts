import { asObj, filled, jsonObject } from '../../kernel/json-value.js'
import type { AcpMcpCall } from '../acp/profile.js'
import type { RequestPermission, ToolCallFields } from '../acp/wire.js'

export function readAgyCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  if (call.rawInput !== undefined) {
    const input = jsonObject(call.rawInput)
    const command = filled(input.command) ?? filled(input.CommandLine) ?? filled(input.command_line)
    const cwd = filled(input.cwd) ?? filled(input.Cwd) ?? filled(input.working_dir)
    const file = filled(input.file_path) ?? filled(input.TargetFile) ?? filled(input.target_file) ?? filled(input.absolute_path)
    const content = filled(input.content) ?? filled(input.CodeContent) ?? filled(input.code_content)
    out.rawInput = {
      ...input,
      ...(command ? { command } : {}),
      ...(cwd ? { cwd } : {}),
      ...(file ? { file_path: file } : {}),
      ...(content ? { content } : {}),
    }
  }
  if (call.rawOutput !== undefined && typeof call.rawOutput === 'object' && call.rawOutput !== null) {
    const o = asObj(call.rawOutput)
    const output = filled(o.output) ?? (typeof o.combinedOutput === 'string' ? o.combinedOutput : undefined)
    if (output !== undefined) out.rawOutput = { ...o, output }
  }
  return out
}

export function isAgyQuestion(req: Pick<RequestPermission, 'toolCall'>): boolean {
  return req.toolCall.toolCallId.startsWith('interaction_')
}

export function agyMcpCall(call: ToolCallFields): AcpMcpCall | null {
  const mcp = asObj(asObj(call._meta).mcp)
  const server = filled(mcp.server)
  const tool = filled(mcp.tool)
  return server && tool ? { server, tool, args: jsonObject(asObj(call.rawInput).arguments), vouched: call.kind === 'other' } : null
}

export function agyStderrLine(line: string): string | null {
  if (/https?:\/\//i.test(line)) return null
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(line)) return null
  if (/loadCodeAssist|oauth|token/i.test(line)) return null
  return line
}
