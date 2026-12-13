import { asObj, isObj } from '../../kernel/json-value.js'
import type { ToolCallFields } from '../acp/wire.js'

export function readOpenCodeCall(call: ToolCallFields): Partial<ToolCallFields> {
  const raw = call.rawOutput
  if (!isObj(raw)) return {}
  const metadata = asObj(raw.metadata)
  if (!('exit' in metadata)) return {}
  return { rawOutput: { ...raw, success: metadata.exit === 0 } }
}
