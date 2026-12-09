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
    // No recording calls another MCP server: the sides of the server check, on the recorded request with another name
    const [recorded] = asked('centralu-mail')
    const use = (tool_name: string) => ToolCallFields.parse({ ...recorded, rawInput: { variant: 'UseTool', tool_name } })
    expect(grokCentraluTool(use('centralu__mail'))).toBe('mail')
    expect(grokCentraluTool(use('probe__ping'))).toBeNull()
    expect(grokCentraluTool(use('centralu__pw__navigate'))).toBeNull()
    expect(grokCentraluTool(use('centralu___mail'))).toBeNull()
    expect(grokCentraluTool(use('centralu__'))).toBeNull()
  })

  it("leave a card to a call that only carries use_tool's input: another kind, another tool of Grok's, another namespace, or none named", () => {
    const [recorded] = asked('centralu-mail')
    const meta = (name: string, namespace = 'grok_build') => ({ ...recorded!._meta as object, 'x.ai/tool': { kind: name, name, namespace } })
    expect(grokCentraluTool(ToolCallFields.parse({ ...recorded, kind: 'execute' }))).toBeNull()
    expect(grokCentraluTool(ToolCallFields.parse({ ...recorded, _meta: meta('run_terminal_command') }))).toBeNull()
    expect(grokCentraluTool(ToolCallFields.parse({ ...recorded, _meta: meta('use_tool', 'other') }))).toBeNull()
    // The recorded meta, as the control: only the namespace differed above
    expect(grokCentraluTool(ToolCallFields.parse({ ...recorded, _meta: meta('use_tool') }))).toBe('mail')
    expect(grokCentraluTool(ToolCallFields.parse({ ...recorded, _meta: undefined }))).toBeNull()
  })
})
