import { describe, expect, it } from 'vitest'
import { ToolCallFields } from '../acp/wire.js'
import { readGrokCall } from './shape.js'

/** A first `tool_call` as Grok 1.0.106 sends it (recordings `approval`, `basic`, `tool-error`, `centralu-mail`): its kind in its own `_meta` */
const first = (ownKind: string, rawInput: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ToolCallFields.parse({ toolCallId: 'c', title: 'x', rawInput, _meta: { 'x.ai/tool': { version: 1, name: 'x', kind: ownKind } }, ...more })

describe("Grok's calls read in the core's shape", () => {
  it('takes the kind from its own tool kind, its write as an edit, and none it is not an ACP kind', () => {
    expect(readGrokCall(first('execute', { command: 'echo hi' })).kind).toBe('execute')
    expect(readGrokCall(first('read', { target_file: 'a.txt' })).kind).toBe('read')
    expect(readGrokCall(first('write', { file_path: 'a.txt', content: 'x' })).kind).toBe('edit')
    expect(readGrokCall(first('search_tool', { query: 'q' })).kind).toBeUndefined()
    // A frame that names ACP's kind keeps it
    expect(readGrokCall(first('write', { file_path: 'a.txt' }, { kind: 'delete' })).kind).toBeUndefined()
    expect(readGrokCall(ToolCallFields.parse({ toolCallId: 'c', rawInput: { command: 'ls' } })).kind).toBeUndefined()
  })

  it('names the file its input names, unless the frame has locations', () => {
    expect(readGrokCall(first('write', { file_path: 'a.txt' })).locations).toEqual([{ path: 'a.txt' }])
    expect(readGrokCall(first('read', { target_file: 'b.txt' })).locations).toEqual([{ path: 'b.txt' }])
    expect(readGrokCall(first('write', { file_path: 'a.txt' }, { locations: [{ path: 'kept.txt' }] })).locations).toBeUndefined()
    expect(readGrokCall(first('execute', { command: 'ls' })).locations).toBeUndefined()
  })

  it("reads a command's exit code as ACP's, and leaves an output without one alone", () => {
    const ended = ToolCallFields.parse({ toolCallId: 'c', status: 'completed', rawOutput: { type: 'Bash', exit_code: 3 } })
    expect(readGrokCall(ended).rawOutput).toEqual({ type: 'Bash', exit_code: 3, exitCode: 3 })
    expect(readGrokCall(ToolCallFields.parse({ toolCallId: 'c', rawOutput: { type: 'Bash' } })).rawOutput).toBeUndefined()
  })

  it("reads an MCP tool's answer as the call's output (recording `centralu-mail`), and leaves another output alone", () => {
    const answered = ToolCallFields.parse({ toolCallId: 'c', status: 'completed', rawOutput: { type: 'MCP', tool_name: 'mail', output: { OkayOutput: 'Sent.' } } })
    expect(readGrokCall(answered).rawOutput).toMatchObject({ type: 'MCP', output: 'Sent.' })
    expect(readGrokCall(ToolCallFields.parse({ toolCallId: 'c', rawOutput: { type: 'MCP', output: 'plain' } })).rawOutput).toBeUndefined()
  })
})
