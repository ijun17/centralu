import { asObj, isObj, jsonObject } from '../../kernel/json-value.js'
import type { AcpMcpCall } from '../acp/profile.js'
import { CENTRALU_MCP_NAME, MINIAPP_TOOL, OLD_MINIAPP_TOOL } from '../contract/tool-contract.js'
import type { ToolCallFields } from '../acp/wire.js'

export function readOpenCodeCall(call: ToolCallFields): Partial<ToolCallFields> {
  const raw = call.rawOutput
  if (!isObj(raw)) return {}
  const metadata = asObj(raw.metadata)
  if (!('exit' in metadata)) return {}
  return { rawOutput: { ...raw, success: metadata.exit === 0 } }
}

const OWN_TITLES = new Map(['mail', 'sessions', MINIAPP_TOOL, OLD_MINIAPP_TOOL, 'centralu'].map((tool) => [`${CENTRALU_MCP_NAME}_${tool}`, tool]))

export function openCodeMcpCall(call: ToolCallFields): AcpMcpCall | null {
  const tool = call.kind === 'other' ? OWN_TITLES.get(call.title ?? '') : undefined
  return tool ? { server: CENTRALU_MCP_NAME, tool, args: jsonObject(call.rawInput), vouched: false } : null
}
