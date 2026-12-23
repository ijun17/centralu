import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const script = vi.hoisted(() => ({ messages: [] as unknown[], release: () => {}, options: {} as Record<string, unknown> }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: { options?: Record<string, unknown> }) => {
    script.options = args.options ?? {}
    return {
      async *[Symbol.asyncIterator]() {
        for (const m of script.messages) yield m
        await new Promise<void>((r) => (script.release = r))
      },
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')

const AGENT = 'toolu_015K5NBc2gup8ch4DVP7XQCD'
const SUB_1 = 'toolu_01GUgRASrjyeyDCL13txAFdC'
const SUB_2 = 'toolu_01BbrkvPiSVUQag9pc8X8DZC'
const SUB_EDIT = 'toolu_01EditBySubagent00000000'

const delta = (text: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } },
})
const parentText = (text: string) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 12, output_tokens: 34 } },
})
const sub = (content: unknown[]) => ({
  type: 'assistant',
  parent_tool_use_id: AGENT,
  message: { role: 'assistant', content, usage: { input_tokens: 99_999, output_tokens: 77_777 } },
})
const subResult = (id: string, text: string) => ({
  type: 'user',
  parent_tool_use_id: AGENT,
  subagent_type: 'general-purpose',
  task_description: 'Research the build',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
})
const result = { type: 'result', subtype: 'success', modelUsage: {} }

const REPORT =
  'I checked all 13 items against official docs and source code. Several of the assumptions do not hold, ' +
  'most importantly on the boundaries test.'

const FIRST = '별도 작업이라 범위에서 뺐고, 결과 보고에 어디에 이름이 남았'
const SECOND = '는지 적게 했습니다.'
const LATER = 'The investigation is back.'

const backgroundRun = [
  { type: 'system', subtype: 'init', session_id: 'ext-1' },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: AGENT,
          name: 'Agent',
          input: { description: 'Research the build', subagent_type: 'general-purpose', prompt: '…', run_in_background: true },
        },
      ],
    },
  },
  {
    type: 'system',
    subtype: 'task_started',
    task_id: 'a19ec1fdf94e35cfc',
    tool_use_id: AGENT,
    description: 'Research the build',
    subagent_type: 'general-purpose',
    is_backgrounded: true,
    spawn_depth: 1,
    task_type: 'local_agent',
  },
  {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: AGENT,
          content: [
            {
              type: 'text',
              text: 'Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: a19ec1fdf94e35cfc',
            },
          ],
        },
      ],
    },
    tool_use_result: {
      isAsync: true,
      status: 'async_launched',
      agentId: 'a19ec1fdf94e35cfc',
      description: 'Research the build',
      prompt: '…',
      outputFile: '/private/tmp/claude-501/x/tasks/a19ec1fdf94e35cfc.output',
    },
  },
  delta(FIRST),
  sub([{ type: 'thinking', thinking: '' }]),
  sub([{ type: 'tool_use', id: SUB_1, name: 'Bash', input: { command: "sed -n '56,200p' tooling/boundaries.test.ts" } }]),
  {
    type: 'system',
    subtype: 'task_progress',
    task_id: 'a19ec1fdf94e35cfc',
    tool_use_id: AGENT,
    description: 'Running sed',
    usage: { total_tokens: 12138, tool_uses: 1, duration_ms: 2473 },
    last_tool_name: 'Bash',
  },
  delta(SECOND),
  parentText(FIRST + SECOND),
  result,
  subResult(SUB_1, "describe('ui layer boundary', () => {"),
  sub([{ type: 'tool_use', id: SUB_2, name: 'Grep', input: { pattern: 'boundaries' } }]),
  subResult(SUB_2, 'tooling/boundaries.test.ts'),
  sub([{ type: 'tool_use', id: SUB_EDIT, name: 'Edit', input: { file_path: '/repo/tooling/boundaries.test.ts', old_string: 'a', new_string: 'b' } }]),
  subResult(SUB_EDIT, 'ok'),
  sub([{ type: 'text', text: REPORT }]),
  { type: 'system', subtype: 'task_updated', task_id: 'a19ec1fdf94e35cfc', patch: { status: 'completed', end_time: 1 } },
  {
    type: 'system',
    subtype: 'task_notification',
    task_id: 'a19ec1fdf94e35cfc',
    tool_use_id: AGENT,
    status: 'completed',
    output_file: '/private/tmp/claude-501/x/tasks/a19ec1fdf94e35cfc.output',
    summary: REPORT,
    usage: { total_tokens: 13620, tool_uses: 3, duration_ms: 134_000 },
  },
  { type: 'system', subtype: 'init', session_id: 'ext-1' },
  delta(LATER),
  parentText(LATER),
  result,
]

async function run(messages: unknown[]): Promise<NormalizedEvent[]> {
  script.messages = messages
  const events: NormalizedEvent[] = []
  const adapter = new ClaudeAdapter(CLAUDE_CLI)
  const handle = await adapter.createSession({ sessionId: 's1', cwd: '/repo', permissionPreset: 'auto' }, (e) => events.push(e))
  await new Promise((r) => setTimeout(r, 20))
  await handle.dispose()
  script.release()
  return events
}

const texts = (events: NormalizedEvent[]) =>
  events.flatMap((e) => (e.type === 'message_delta' ? [e.text] : [])).join('')

describe('a subagent\'s messages are not the parent\'s conversation (#98)', () => {
  it('the parent\'s text is the parent\'s alone — a subagent\'s report does not leak into the parent\'s answer', async () => {
    const events = await run(backgroundRun)
    expect(texts(events)).toBe(FIRST + SECOND + LATER)
  })

  it('the parent\'s tool calls are the parent\'s alone — a subagent\'s calls and results add no lines to the conversation', async () => {
    const events = await run(backgroundRun)
    expect(events.filter((e) => e.type === 'tool_call').map((e) => (e as { callId: string }).callId)).toEqual([AGENT])
    expect(
      events.filter((e) => e.type === 'tool_result' && [SUB_1, SUB_2, SUB_EDIT].includes(e.callId)),
    ).toEqual([])
  })

  it('one chunk of the parent\'s text is not split by someone else\'s event — `남았` / Bash / `는지` never happens again', async () => {
    const events = await run(backgroundRun)
    const first = events.findIndex((e) => e.type === 'message_delta' && e.text === FIRST)
    const second = events.findIndex((e) => e.type === 'message_delta' && e.text === SECOND)
    expect(first).toBeGreaterThanOrEqual(0)
    expect(second).toBeGreaterThan(first)
    const between = events.slice(first + 1, second).map((e) => e.type)
    expect(between.filter((t) => t === 'tool_call' || t === 'tool_result' || t === 'message_delta')).toEqual([])
  })

  it('a subagent\'s usage does not overwrite the parent\'s own usage', async () => {
    const events = await run(backgroundRun)
    const usage = events.filter((e) => e.type === 'usage_update').map((e) => e.tokens.inputTokens)
    expect(usage).not.toContain(99_999)
  })
})

describe('a subagent\'s work attaches to the Agent card that launched it (#98)', () => {
  it('every step goes to that card\'s live output — who did it is recorded by callId', async () => {
    const events = await run(backgroundRun)
    const live = events
      .filter((e) => e.type === 'tool_output_delta' && e.callId === AGENT)
      .map((e) => (e as { text: string }).text)
      .join('')
    expect(live).toContain("sed -n '56,200p' tooling/boundaries.test.ts")
    expect(live).toContain('Grep: boundaries')
    expect(live).toContain('Edit: /repo/tooling/boundaries.test.ts')
  })

  it('a file edited by a subagent still counts as touched by this session (conflict detection, highlighting)', async () => {
    const events = await run(backgroundRun)
    expect(events).toContainEqual({ type: 'files_touched', sessionId: 's1', paths: ['/repo/tooling/boundaries.test.ts'] })
  })

  it('a background agent\'s card closes exactly once, when it finishes — carrying the report\'s opening and the step count', async () => {
    const events = await run(backgroundRun)
    const results = events.filter((e) => e.type === 'tool_result' && e.callId === AGENT)
    expect(results).toHaveLength(1)
    const [done] = results as Extract<NormalizedEvent, { type: 'tool_result' }>[]
    expect(done?.ok).toBe(true)
    expect(done?.summary).toContain('3 tool uses')
    expect(done?.summary).toContain('I checked all 13 items')
    expect(done?.summary).not.toContain('Async agent launched')
    const notified = events.findIndex((e) => e.type === 'tool_output_delta' && e.text.includes('Edit:'))
    expect(events.indexOf(done!)).toBeGreaterThan(notified)
  })

  it('closes the card when an agent finishes mid-write, between chunks that name the parent\'s message', async () => {
    const notification = backgroundRun.find((m) => (m as { subtype?: string }).subtype === 'task_notification')
    const events = await run([
      ...backgroundRun.slice(0, 4),
      { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'msg_parent' } } },
      { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Two are back.' } } },
      delta('The local investigation is back too. A Codex'),
      notification,
      delta(' session quietly refuses when an add-on tool is called.'),
      parentText('The local investigation is back too. A Codex session quietly refuses when an add-on tool is called.'),
      result,
    ])
    const kinds = events.map((e) => (e.type === 'tool_result' ? `result:${e.callId}` : e.type))
    expect(kinds.indexOf(`result:${AGENT}`)).toBeLessThan(kinds.lastIndexOf('message_delta'))
    expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(1)
    const chunks = events.flatMap((e) => (e.type === 'message_delta' || e.type === 'reasoning_delta' ? [e.messageId] : []))
    expect(chunks).toEqual(['msg_parent', 'msg_parent', 'msg_parent'])
  })

  it('does not leave a card open if the session closes before the agent reports back — the agent vanished along with the process', async () => {
    const events = await run(backgroundRun.slice(0, 7))
    const results = events.filter((e) => e.type === 'tool_result' && e.callId === AGENT)
    expect(results).toEqual([
      { type: 'tool_result', sessionId: 's1', callId: AGENT, ok: false, summary: 'The session closed before this agent reported back' },
    ])
  })

  it('the card\'s title is the work handed to the agent — "Agent" alone does not say what the card is for', async () => {
    const events = await run(backgroundRun)
    const call = events.find((e) => e.type === 'tool_call')
    expect(call).toMatchObject({ callId: AGENT, summary: { tool: 'Agent', title: 'Research the build' } })
  })
})

describe('the parent body\'s duplicate-prevention flag belongs to the parent (#98)', () => {
  it('the parent\'s text is emitted once even when a subagent message lands between its last delta and its body', async () => {
    const events = await run([
      { type: 'system', subtype: 'init', session_id: 'ext-1' },
      delta("the parent's "),
      delta('paragraph'),
      sub([{ type: 'tool_use', id: SUB_1, name: 'Bash', input: { command: 'ls' } }]),
      parentText("the parent's paragraph"),
      result,
    ])
    expect(texts(events)).toBe("the parent's paragraph")
  })
})

describe('replayed from the replies stored twice (#98)', () => {
  it('a background agent thinking while the parent streams its answer does not make the parent say it again', async () => {
    const events = await run([
      ...backgroundRun.slice(0, 4),
      result,
      { type: 'system', subtype: 'init', session_id: 'ext-1' },
      delta('The screen groundwork is done too (five commits). '),
      delta('It was built on main from before the runtime merged, so first, how large the conflict is.'),
      sub([{ type: 'thinking', thinking: '' }]),
      parentText(
        'The screen groundwork is done too (five commits). It was built on main from before the runtime merged, so first, how large the conflict is.',
      ),
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_parentGitStatus', name: 'Bash', input: { command: 'git status --short' } }] },
      },
    ])
    expect(texts(events)).toBe(
      'The screen groundwork is done too (five commits). It was built on main from before the runtime merged, so first, how large the conflict is.',
    )
  })

  it('the parent says the session limit once when its background agent hit it first', async () => {
    const LIMIT = "You've hit your session limit · resets 7:50pm"
    const notice = (parent: string | null) => ({
      type: 'assistant',
      parent_tool_use_id: parent,
      error: 'rate_limit',
      message: {
        model: '<synthetic>',
        role: 'assistant',
        type: 'message',
        stop_reason: 'stop_sequence',
        stop_sequence: '',
        content: [{ type: 'text', text: LIMIT }],
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    })
    const events = await run([
      ...backgroundRun.slice(0, 4),
      result,
      notice(AGENT),
      {
        type: 'system',
        subtype: 'task_notification',
        task_id: 'a19ec1fdf94e35cfc',
        tool_use_id: AGENT,
        status: 'failed',
        output_file: '/private/tmp/claude-501/x/tasks/a19ec1fdf94e35cfc.output',
        summary: `Agent "Research the build" failed: Agent terminated early due to an API error: ${LIMIT} (error type rate_limit, HTTP 429)`,
        usage: { total_tokens: 91_204, tool_uses: 57, duration_ms: 1_734_000 },
      },
      { type: 'system', subtype: 'init', session_id: 'ext-1' },
      notice(null),
      { type: 'result', subtype: 'success', is_error: true, result: LIMIT, modelUsage: {} },
    ])
    expect(texts(events)).toBe('')
    expect(events.filter((e) => e.type === 'tool_result' && e.callId === AGENT)).toMatchObject([{ ok: false }])
    expect(events.filter((e) => e.type === 'error')).toMatchObject([{ error: { message: LIMIT } }])
  })
})

describe('a foreground agent\'s result (#98)', () => {
  it('the card carries the report and the step count — not the preamble meant for the model', async () => {
    const events = await run([
      { type: 'system', subtype: 'init', session_id: 'ext-1' },
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: AGENT, name: 'Agent', input: { description: 'probe fg', prompt: '…' } }] },
      },
      sub([{ type: 'tool_use', id: SUB_1, name: 'Bash', input: { command: 'echo sub-one' } }]),
      subResult(SUB_1, 'sub-one'),
      {
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: AGENT,
              content: [{ type: 'text', text: "[Subagent hand-back] The text below is the final report of a subagent this session started.\n\nI'm done." }],
            },
          ],
        },
        tool_use_result: {
          status: 'completed',
          agentId: 'a567ed393c31c63e1',
          agentType: 'general-purpose',
          prompt: '…',
          content: [{ type: 'text', text: "I'm done." }],
          totalToolUseCount: 1,
          totalDurationMs: 4096,
          totalTokens: 14521,
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: null, cache_read_input_tokens: null, server_tool_use: null, service_tier: null, cache_creation: null },
        },
      },
      result,
    ])
    const results = events.filter((e) => e.type === 'tool_result') as Extract<NormalizedEvent, { type: 'tool_result' }>[]
    expect(results.map((r) => r.callId)).toEqual([AGENT])
    expect(results[0]?.summary).toContain('1 tool use')
    expect(results[0]?.summary).toContain("I'm done.")
    expect(results[0]?.summary).not.toContain('[Subagent hand-back]')
  })
})

describe('what a subagent did is kept under the card that launched it (#222)', () => {
  const steps = (events: NormalizedEvent[], parent = AGENT) =>
    events.flatMap((e) => (e.type === 'subagent_event' && e.parentCallId === parent ? [e.step] : []))

  it('every step is tagged with the launch call: its calls with their input, their results with their output, its text', async () => {
    const events = await run(backgroundRun)
    expect(steps(events)).toEqual([
      {
        type: 'tool_call', sessionId: 's1', callId: SUB_1,
        summary: { tool: 'Bash', title: "sed -n '56,200p' tooling/boundaries.test.ts", paths: [] },
        input: { command: "sed -n '56,200p' tooling/boundaries.test.ts" },
      },
      { type: 'tool_result', sessionId: 's1', callId: SUB_1, ok: true, summary: "describe('ui layer boundary', () => {", output: "describe('ui layer boundary', () => {" },
      { type: 'tool_call', sessionId: 's1', callId: SUB_2, summary: { tool: 'Grep', title: 'Grep: boundaries', paths: [] }, input: { pattern: 'boundaries' } },
      { type: 'tool_result', sessionId: 's1', callId: SUB_2, ok: true, summary: 'tooling/boundaries.test.ts', output: 'tooling/boundaries.test.ts' },
      {
        type: 'tool_call', sessionId: 's1', callId: SUB_EDIT,
        summary: { tool: 'Edit', title: 'Edit: /repo/tooling/boundaries.test.ts', paths: ['/repo/tooling/boundaries.test.ts'] },
        input: { file_path: '/repo/tooling/boundaries.test.ts', old_string: 'a', new_string: 'b' },
      },
      { type: 'tool_result', sessionId: 's1', callId: SUB_EDIT, ok: true, summary: 'ok', output: 'ok' },
      { type: 'message_delta', sessionId: 's1', role: 'assistant', text: REPORT },
    ])
  })

  it('a subagent\'s readable thinking is kept as its reasoning', async () => {
    const events = await run([
      ...backgroundRun.slice(0, 4),
      sub([{ type: 'thinking', thinking: 'Look at the boundaries test first.' }]),
      result,
    ])
    expect(steps(events)).toEqual([{ type: 'reasoning_delta', sessionId: 's1', text: 'Look at the boundaries test first.' }])
  })

  it('an agent launched by a subagent keeps its steps under its own card, inside the first one\'s', async () => {
    const NESTED = 'toolu_01NestedAgent0000000000'
    const events = await run([
      ...backgroundRun.slice(0, 4),
      sub([{ type: 'tool_use', id: NESTED, name: 'Agent', input: { description: 'Look deeper', prompt: '…' } }]),
      {
        type: 'assistant',
        parent_tool_use_id: NESTED,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_deep', name: 'Bash', input: { command: 'pwd' } }] },
      },
      result,
    ])
    expect(steps(events).map((s) => (s.type === 'tool_call' ? s.callId : s.type))).toEqual([NESTED])
    expect(steps(events, NESTED).map((s) => (s.type === 'tool_call' ? s.callId : s.type))).toEqual(['toolu_deep'])
  })

  it('the live line per step on the card stays', async () => {
    const events = await run(backgroundRun)
    const at = events.findIndex((e) => e.type === 'subagent_event' && e.step.type === 'tool_call' && e.step.callId === SUB_2)
    expect(events[at - 1]).toEqual({ type: 'tool_output_delta', sessionId: 's1', callId: AGENT, text: 'Grep: boundaries\n' })
  })

  it('asks the SDK for the subagent\'s text and thinking, not only its tool blocks', async () => {
    await run([result])
    expect(script.options.forwardSubagentText).toBe(true)
  })
})
