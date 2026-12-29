import { describe, expect, it, vi } from 'vitest'
import { RpcError } from '../acp/connection.js'
import { ToolCallFields } from '../acp/wire.js'
import { asObj } from '../../kernel/json-value.js'
import { loadRecording, recordedFolders, recordingAt } from '../frames/replay.test-helpers.js'
import { GROK_OWN_NOTIFICATIONS, grokFailure, grokListPartial, grokPictures, grokUpdate, readGrokCall, readGrokChunk } from './shape.js'
import { settle, turn } from './turn.test-helpers.js'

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

describe("Grok's texts", () => {
  const chunk = (text: string, _meta?: object, content: object = {}) => ({ sessionId: 'ses', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text, ...content } }, ...(_meta ? { _meta } : {}) })
  const idOf = (params: unknown) => asObj(asObj(readGrokChunk(params)).update).messageId

  it("are told apart by the turn and the model's answer: a goal's rounds (recording `goal`)", () => {
    const texts = new Map<unknown, string>()
    for (const { dir, msg } of recordingAt(new URL('../acp/recordings/grok-1.0.116/goal.jsonl', import.meta.url)).frames) {
      const update = asObj(asObj(msg?.params).update)
      if (dir === 'in' && update.sessionUpdate === 'agent_message_chunk') texts.set(idOf(msg!.params), String(asObj(update.content).text))
    }
    expect([...texts.values()].filter((t) => t.startsWith('work'))).toEqual(['work 2. ', 'work 3. ', 'work 8. ', 'work 8.'])
  })

  it("keep a line Grok writes itself apart: it carries the last answer's mark into the next turn, or none (#3416)", () => {
    const ids = [chunk('work 6.', { promptId: 'a', streamStartMs: 1 }), chunk('Goal resumed.', { promptId: 'b', streamStartMs: 1 }), chunk('work 7.', { promptId: 'b', streamStartMs: 2 }), chunk('Goal cleared.', { promptId: 'c' })].map(idOf)
    expect(new Set(ids).size).toBe(4)
    expect(ids).not.toContain(undefined)
    expect(idOf(chunk('no mark'))).toBeUndefined()
  })

  it('are what the person typed, not the frame Grok put around a message sent during a turn', () => {
    const framed = chunk('The user sent a message while you were working:\n<user_query>\nalso this\n</user_query>', undefined, { _meta: { displayText: 'also this' } })
    expect(readGrokChunk(framed)).toMatchObject({ sessionId: 'ses', update: { content: { type: 'text', text: 'also this' } } })
  })

  it('are not read from a frame that holds none', () => {
    const call = { sessionId: 'ses', update: { sessionUpdate: 'tool_call', toolCallId: 'c', content: [] }, _meta: { promptId: 'a', streamStartMs: 1 } }
    expect([call, null].map(readGrokChunk)).toEqual([undefined, undefined])
  })
})

it("names a compaction as it did live when the conversation is loaded (recording `context`)", () => {
  const ids = recordingAt(new URL('../acp/recordings/grok-1.0.116/context.jsonl', import.meta.url)).frames.flatMap(({ msg }) => {
    const read = msg?.method === '_x.ai/session_notification' || msg?.method === '_x.ai/session/update' ? grokUpdate(msg.params) : null
    return read && 'update' in read && read.update.sessionUpdate === 'compaction_update' && read.update.status === 'completed' ? [`${String(msg!.method)} ${read.update.compactionId.slice(-3)}`] : []
  })
  expect(ids).toEqual(['_x.ai/session_notification -27', '_x.ai/session_notification -35', '_x.ai/session/update -27', '_x.ai/session/update -35'])
})

describe('a picture Grok makes itself', () => {
  it('is read from where Grok saved it, made or edited', async () => {
    const t = await turn()
    const ends = (toolCallId: string, type: string, path: string) => t.update('ses', 'tool_call_update', { toolCallId, status: 'completed', rawOutput: { type, path, filename: 'x', session_folder: 'images' } })
    ends('made', 'ImageGen', '/no-such-folder/1.jpg')
    ends('edited', 'ImageEdit', '/no-such-folder/2.jpg')
    const pictures = () => t.events.flatMap((e) => (e.type === 'message_image' ? [e.path] : [])).sort()
    await vi.waitFor(() => expect(pictures()).toEqual(['/no-such-folder/1.jpg', '/no-such-folder/2.jpg']))
  })

  it('is no video, and none when Grok saved no file here', () => {
    const saved = (type: string, path: string) => grokPictures(ToolCallFields.parse({ toolCallId: 'c', rawOutput: { type, path } }))
    expect([saved('ImageToVideo', '/a/1.mp4'), saved('ImageGen', '')]).toEqual([[], []])
    expect(saved('ImageGen', '/a/1.jpg')).toEqual(['/a/1.jpg'])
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

const goal = (status: string, more: object = {}) => ({ goal_id: 'g', objective: 'make a.txt say b', status, total_worker_rounds: 0, tokens_used: 500, token_budget: null, pause_message: null, ...more })

async function shown(...told: Parameters<Awaited<ReturnType<typeof turn>>['tell']>[]) {
  const t = await turn()
  for (const args of told) t.tell(...args)
  await settle()
  return t.events.flatMap((e) => (e.type === 'goal' ? [e.goal] : []))
}

describe("Grok's goal", () => {
  it.each([
    ['active', 'active'],
    ['user_paused', 'paused'],
    ['back_off_paused', 'paused'],
    ['no_progress_paused', 'paused'],
    ['infra_paused', 'paused'],
    ['blocked', 'blocked'],
    ['budget_limited', 'budgetLimited'],
  ])('told as %s is shown as %s', async (told, status) => {
    expect(await shown(['goal_updated', goal(told)])).toEqual([{ objective: 'make a.txt say b', status, tokensUsed: 500 }])
  })

  it('has its rounds, its reason and its budget once Grok gives them, and is gone when done or cleared', async () => {
    const full = goal('blocked', { total_worker_rounds: 3, pause_message: 'no key', token_budget: 9000 })
    expect(await shown(['goal_updated', full], ['goal_updated', goal('complete')], ['goal_updated', full], ['goal_updated', goal('cleared')])).toEqual([
      { objective: 'make a.txt say b', status: 'blocked', tokensUsed: 500, iterations: 3, reason: 'no key', tokenBudget: 9000 },
      null,
      { objective: 'make a.txt say b', status: 'blocked', tokensUsed: 500, iterations: 3, reason: 'no key', tokenBudget: 9000 },
      null,
    ])
  })

  it('is not taken from another conversation, nor from what Grok repeats when one is opened again', async () => {
    expect(await shown(['goal_updated', goal('blocked'), 'kid'], ['goal_updated', goal('blocked'), 'ses', '_x.ai/session/update'], ['goal_updated', goal('active')])).toMatchObject([{ status: 'active' }])
  })
})
