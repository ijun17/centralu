import { describe, expect, it } from 'vitest'
import { ToolCallFields } from '../acp/wire.js'
import { recordingAt } from '../frames/replay.test-helpers.js'
import { grokCentraluTool } from './shape.js'

const asked = (scenario: string) =>
  recordingAt(new URL(`../acp/recordings/grok-1.0.106/${scenario}.jsonl`, import.meta.url))
    .frames.filter((f) => f.dir === 'in' && f.msg?.method === 'session/request_permission')
    .map((f) => ToolCallFields.parse((f.msg?.params as { toolCall?: unknown } | undefined)?.toolCall))

describe("Grok's calls to Centralu's own tools", () => {
  it('are read from the tool Grok names in use_tool, as it asked about each in the recording', () => {
    expect(asked('centralu-mail').map(grokCentraluTool)).toEqual(['mail', 'sessions', 'mail'])
  })

  it('leave every other request to a card: a file write, another server, one whose name only starts with ours, no tool', () => {
    expect(asked('basic').map(grokCentraluTool)).toEqual([null])
    // No recording calls another MCP server: the sides of the server check
    const use = (tool_name: string) => ToolCallFields.parse({ toolCallId: 'c', kind: 'other', rawInput: { variant: 'UseTool', tool_name } })
    expect(grokCentraluTool(use('probe__ping'))).toBeNull()
    expect(grokCentraluTool(use('centralu__pw__navigate'))).toBeNull()
    expect(grokCentraluTool(use('centralu__'))).toBeNull()
  })
})
