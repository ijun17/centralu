import { CENTRALU_MCP_NAME } from '../../apps/contract.js'
import { asObj, filled, jsonObject } from '../../json-value.js'
import type { RequestPermission, ToolCallFields } from '../acp/wire.js'

/**
 * How Antigravity's ACP agent (1.4.3) names what a call does, read into the shape the ACP core reads
 * (docs/plans/antigravity-adapter.md §5; every shape below is from the spike's recorded frames unless said):
 *
 * | Call | Asked (`session/request_permission`) | Running | Ended |
 * |---|---|---|---|
 * | shell (`execute`) | `rawInput {CommandLine, Cwd, WaitMsBeforeAsync}` | `rawInput {command_line, working_dir}` | `rawOutput {exitCode, combinedOutput, …}` |
 * | edit (`edit`) | `rawInput {TargetFile, CodeContent, …}`, a `diff` content | a new call `<session>:<n>`, `rawInput {file_path}` | `rawOutput` a sentence |
 * | client write (`edit`) | `rawInput {target_file, code_content}` | the same id | — |
 * | MCP (`other`) | title `<server>_<tool>`, `_meta {mcp: {server, tool}}` | the same | `rawOutput` the text |
 * | replayed by `session/load` | `rawInput` as a JSON string | | |
 */

/**
 * The call's fields with the core's names added (`AcpToolShape.readCall`); the agent's own stay beside them. A replayed
 * `rawInput` is a JSON string (`session/load`, measured)
 */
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

/**
 * A question to the person (from the agent's binary; none came up in the spike): `toolCallId` `interaction_<hex>`, no
 * `kind`, one option per answer. Never an approval: picking its first `allow_once` would answer it silently (spike §0.7)
 */
export function isAgyQuestion(req: Pick<RequestPermission, 'toolCall'>): boolean {
  return req.toolCall.toolCallId.startsWith('interaction_')
}

/** Which of Centralu's own tools an MCP call (kind `other` only) is, by `_meta.mcp.server` and `.tool` (measured, s8) */
export function agyCentraluTool(call: ToolCallFields): string | null {
  if (call.kind !== 'other') return null
  const mcp = asObj(asObj(Reflect.get(call, '_meta')).mcp)
  return mcp.server === CENTRALU_MCP_NAME && typeof mcp.tool === 'string' && mcp.tool ? mcp.tool : null
}

/**
 * A stderr line as host.log may carry it: the agent logs addresses naming its account's email and its sign-in at every
 * start (spike stderr), so a line with an address or an email is left out
 */
export function agyStderrLine(line: string): string | null {
  if (/https?:\/\//i.test(line)) return null
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(line)) return null
  if (/loadCodeAssist|oauth|token/i.test(line)) return null
  return line
}
