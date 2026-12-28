import { describe, expect, it } from 'vitest'
import { RpcError } from '../acp/connection.js'
import { ToolCallFields } from '../acp/wire.js'
import { loadRecording, recordedFolders, recordingAt } from '../frames/replay.test-helpers.js'
import { GROK_OWN_NOTIFICATIONS, grokFailure, grokListPartial, readGrokCall } from './shape.js'

const first = (ownKind: string, rawInput: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ToolCallFields.parse({ toolCallId: 'c', title: 'x', rawInput, _meta: { 'x.ai/tool': { version: 1, name: 'x', kind: ownKind } }, ...more })

describe("Grok's calls read in the core's shape", () => {
  it('takes the kind from its own tool kind, its write as an edit, and none it is not an ACP kind', () => {
    expect(readGrokCall(first('execute', { command: 'echo hi' })).kind).toBe('execute')
    expect(readGrokCall(first('read', { target_file: 'a.txt' })).kind).toBe('read')
    expect(readGrokCall(first('write', { file_path: 'a.txt', content: 'x' })).kind).toBe('edit')
    expect(readGrokCall(first('search_tool', { query: 'q' })).kind).toBeUndefined()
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

  it("reads an MCP tool's error as its output too, as its source sends one (`failed`, `output.Error`; none recorded)", () => {
    const failed = ToolCallFields.parse({ toolCallId: 'c', status: 'failed', rawOutput: { type: 'MCP', tool_name: 'mail', output: { Error: 'No such mail.' }, is_error: true } })
    expect(readGrokCall(failed).rawOutput).toMatchObject({ type: 'MCP', output: 'No such mail.' })
  })

  it('drops the description a command carries before it runs (recording `approval`), and keeps what a run or a write says', () => {
    const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }]
    const described = ToolCallFields.parse({ toolCallId: 'c', kind: 'execute', content: text('Write probe-1 to file via tee') })
    expect(readGrokCall(described).content).toEqual([])
    const running = ToolCallFields.parse({ toolCallId: 'c', status: 'in_progress', content: text('probe-1\n') })
    expect(readGrokCall(running).content).toBeUndefined()
    const diff = [{ type: 'diff', path: '<cwd>/probe.txt', oldText: '', newText: 'hi' }]
    expect(readGrokCall(ToolCallFields.parse({ toolCallId: 'c', kind: 'edit', content: diff })).content).toBeUndefined()
  })
})

describe("Grok's list of conversations", () => {
  it('is whole unless a page says it left conversations out', () => {
    const page = recordingAt(new URL('../acp/recordings/grok-1.0.106/history.jsonl', import.meta.url)).frames.find(
      (f) => f.dir === 'in' && (f.msg?.result as { sessions?: unknown } | undefined)?.sessions,
    )!.msg!.result as { _meta: Record<string, unknown> }
    expect(grokListPartial(page)).toBe(false)
    expect(grokListPartial({ ...page, _meta: { ...page._meta, 'x.ai/partial': { conversations: true, reason: 'x' } } })).toBe(true)
    expect(grokListPartial({ sessions: [] })).toBe(false)
  })
})

describe("Grok's own notifications", () => {
  it('are every one its recordings hold, so a session logs only one it adds later as unmapped', () => {
    const folders = recordedFolders(`${import.meta.dirname}/../acp/recordings`).filter((f) => f.dir.startsWith('grok-'))
    const sent = new Set(
      folders.flatMap((folder) =>
        folder.names.flatMap((name) =>
          loadRecording(folder.file(name)).frames.flatMap((r) => {
            const method = r.msg?.method
            return r.dir === 'in' && typeof method === 'string' && method.startsWith('_') ? [method] : []
          }),
        ),
      ),
    )
    expect([...sent].sort()).toEqual(GROK_OWN_NOTIFICATIONS)
  })
})

describe("Grok's failed turn", () => {
  it('is a usage limit on the free plan, spent money at status 402, and otherwise a rate limit only at -32003', () => {
    const code = 'subscription:free-usage-exhausted: 601362/600000'
    const free = { reason: 'usage_limit' }
    expect(grokFailure(new RpcError(-32003, 'Rate limited', `API error (status 429 Too Many Requests): ${code}`))).toEqual(free)
    expect(grokFailure(new RpcError(-32003, 'Rate limited', { message: code }))).toEqual(free)
    expect(grokFailure(new RpcError(-32003, code))).toEqual(free)
    expect(grokFailure(new RpcError(-32603, 'Payment required', { http_status: 402 }))).toEqual({ ...free, credits: true })
    expect(grokFailure(new RpcError(-32003, 'Rate limited', 'Requests per Minute (actual/limit): 22/21'))).toEqual({ reason: 'rate_limited' })
    expect(grokFailure(new RpcError(-32003, 'Rate limited'))).toEqual({ reason: 'rate_limited' })
    expect(grokFailure(new RpcError(-32603, code))).toBeNull()
  })
})
