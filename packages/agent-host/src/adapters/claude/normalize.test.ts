/**
 * Contract tests (T3-2): without the real SDK, this checks against fixtures of the actual message
 * shapes observed during the spike. If the SDK's format changes, this is what breaks first.
 */
import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { DIFF_PREVIEW_CHARS } from '../file-changes.js'
import { IMAGE_MAX_BYTES } from '../images.js'
import { RESULT_SUMMARY_CHARS } from '../tool-result.js'
import { ClaudeStreamNormalizer, approvalDetail, normalizeMessage, toolSummary } from './normalize.js'
import { recordedApprovals, recordedMessages, recordedWhere } from './recorded.test-helpers.js'
import { sdk } from './sdk-message.test-helpers.js'

const SID = 's1'
const n = (msg: unknown) => normalizeMessage(sdk(msg), SID)

describe('streaming deltas', () => {
  const deltas = (scenario: string, kind: string, version?: string) =>
    recordedWhere(scenario, (m) => m.type === 'stream_event' && (m.event as { delta?: { type?: string } }).delta?.type === kind, version)

  it('each text_delta the CLI streamed becomes a message_delta of the same text, in order', () => {
    const sent = deltas('big-output', 'text_delta').map((m) => (m as unknown as { event: { delta: { text: string } } }).event.delta.text)
    expect(sent.length).toBeGreaterThan(5)
    const out = deltas('big-output', 'text_delta').flatMap(n)
    expect(out.map((e) => e.type)).toEqual(sent.map(() => 'message_delta'))
    expect(out.map((e) => (e as { text: string }).text)).toEqual(sent)
    expect(sent.join('')).toContain('150')
  })

  /*
   * Thinking (measured in #58): the body is always "" (encrypted), and only an
   * `estimated_tokens` increment arrives, which is `null` on the delta that closes the block (recorded). So only the
   * fact of progress (`estTokens`) becomes an event — an empty delta is still nothing at all.
   */
  it('a thinking_delta\'s token estimate becomes a reasoning_delta, and the closing one with none is nothing', () => {
    // The run on 2.1.296, where the model thought before its plain answer (on 2.1.316's it did not: the model's choice)
    const out = deltas('basic', 'thinking_delta', 'claude-code-2.1.296').map((m) => n(m))
    expect(out).toEqual([[{ type: 'reasoning_delta', sessionId: SID, estTokens: 50 }], []])
  })

  // No real run sends it: the CLI encrypts its thinking, so a delta never carries the words (hand-written on purpose)
  it('if thinking ever arrives with text, it flows through as-is', () => {
    const out = n({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'let us work out the path', estimated_tokens: 10 } },
    })
    expect(out).toEqual([{ type: 'reasoning_delta', sessionId: SID, text: 'let us work out the path', estTokens: 10 }])
  })

  it('ignores a delta with no content', () => {
    expect(n({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta' } } })).toEqual([])
  })
})

/*
 * A body that arrives with no deltas (dogfooding: "the CC usage skill's message isn't showing
 * up?").
 *
 * An answer the CLI synthesizes locally, like /usage, produces zero stream_events and one
 * whole-body assistant message (measured — 0 deltas, a 1,046-character body). Rendering the body
 * only from deltas means the command ran but the answer never shows up in the UI at all.
 * Conversely, emitting it again on a turn that was streamed appends the same text twice — the
 * `textStreamed` flag is the fork in that road.
 */
describe('an assistant body that arrives with no deltas', () => {
  const assistant = {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Usage: 18%' }] },
  }

  it('emits the whole body as a message_delta when there were no deltas — this is the path /usage\'s answer takes', () => {
    const events = normalizeMessage(sdk(assistant), SID, { textStreamed: false })
    expect(events).toContainEqual({ type: 'message_delta', sessionId: SID, role: 'assistant', text: 'Usage: 18%' })
  })

  it('does not emit a body again once it already went out as deltas — appearing twice would be a new bug', () => {
    const events = normalizeMessage(sdk(assistant), SID, { textStreamed: true })
    expect(events.filter((e) => e.type === 'message_delta')).toEqual([])
  })

  it('a stopped turn that streamed text ends no body with an assistant message, yet the next turn whole body with no deltas is still shown (#168)', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'half a sent' } } }))
    stream.push(sdk({ type: 'result', subtype: 'error_during_execution', modelUsage: {} }))
    const events = stream.push(sdk(assistant))
    expect(events).toContainEqual({ type: 'message_delta', sessionId: SID, role: 'assistant', text: 'Usage: 18%' })
  })

  it('local command output (system/local_command_output) is also a body — the same generalized channel', () => {
    const events = normalizeMessage(
      sdk({ type: 'system', subtype: 'local_command_output', content: 'command output content' }),
      SID,
    )
    expect(events).toContainEqual({ type: 'message_delta', sessionId: SID, role: 'assistant', text: 'command output content' })
  })

  it('active_goal becomes a goal event (2026-09-07 — the judgment behind /goal\'s Stop hook)', () => {
    const events = normalizeMessage(sdk(
      {
        type: 'active_goal',
        value: { condition: 'all tests pass', iterations: 3, set_at: 1, tokens_at_start: 10, last_reason: '2 failures' },
        session_id: 'x',
      }),
      SID,
    )
    expect(events).toEqual([
      {
        type: 'goal',
        sessionId: SID,
        goal: { objective: 'all tests pass', status: 'active', iterations: 3, reason: '2 failures' },
      },
    ])
  })

  it('active_goal with value=null is a clear notification (including having been achieved)', () => {
    const events = normalizeMessage(sdk({ type: 'active_goal', value: null }), SID)
    expect(events).toEqual([{ type: 'goal', sessionId: SID, goal: null }])
  })
})

describe('tool calls (the actual shape from the spike)', () => {
  it('a Bash tool_use becomes a tool_call, with the full command text as its title', () => {
    const call = recordedWhere('tools', (m) => m.type === 'assistant' && JSON.stringify(m).includes('"name":"Bash"'))
    const out = call.flatMap(n).filter((e) => e.type === 'tool_call')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ type: 'tool_call', callId: 'toolu_000003', summary: { tool: 'Bash', title: 'touch tools-done.txt' } })
  })

  // Found by the recordings: on Windows the CLI offers a PowerShell tool beside Bash, and it ran the commands. It is a command like Bash is
  it('a PowerShell tool_use is a command too: its command is the title, and the approval it asks for is a command card', () => {
    const out = recordedWhere('approval', (m) => m.type === 'assistant' && JSON.stringify(m).includes('"name":"PowerShell"')).flatMap(n).filter((e) => e.type === 'tool_call')
    expect(out[0]).toMatchObject({ summary: { tool: 'PowerShell', title: 'touch probe-1.txt' } })
    const asked = recordedApprovals('approval')[0]!
    expect(asked.tool).toBe('PowerShell')
    expect(approvalDetail(asked.tool, asked.input, '/p')).toEqual({ kind: 'command', command: 'touch probe-1.txt', cwd: '/p' })
  })

  it('a Write marks its file (for conflict detection) once its result says it went through', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const call = stream.push(sdk({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Write', input: { file_path: '/tmp/hello.txt', content: 'hi' } }] },
    }))
    expect(call.map((e) => e.type)).toEqual(['tool_call'])
    const done = stream.push(sdk({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'wrote' }] } }))
    expect(done.map((e) => e.type)).toEqual(['tool_result', 'files_touched'])
    expect(done[1]).toMatchObject({ type: 'files_touched', paths: ['/tmp/hello.txt'] })
  })

  it('an edit the person denied marks no file (#843)', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const events = [
      ...stream.push(sdk({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' } }] } })),
      ...stream.push(sdk({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'The user denied this edit', is_error: true }] },
      })),
    ]
    expect(events.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])
  })

  it("a subagent's edit marks its file once its own result went through (#843)", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const call = stream.push(sdk({
      type: 'assistant',
      parent_tool_use_id: 'agent1',
      message: { content: [{ type: 'tool_use', id: 's1', name: 'Edit', input: { file_path: '/repo/b.ts', old_string: 'a', new_string: 'b' } }] },
    }))
    expect(call.some((e) => e.type === 'files_touched')).toBe(false)
    const done = stream.push(sdk({
      type: 'user',
      parent_tool_use_id: 'agent1',
      message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }] },
    }))
    expect(done.find((e) => e.type === 'files_touched')).toMatchObject({ paths: ['/repo/b.ts'] })
  })

  it("a TodoWrite call is the session's plan as well as its card (#843)", () => {
    const todos = [
      { content: 'Read the code', status: 'completed', activeForm: 'Reading the code' },
      { content: 'Fix the bug', status: 'in_progress', activeForm: 'Fixing the bug' },
      { content: 'Run the tests', status: 'pending', activeForm: 'Running the tests' },
    ]
    const out = n({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos } }] } })
    expect(out.map((e) => e.type)).toEqual(['tool_call', 'plan_update'])
    expect(out[1]).toEqual({
      type: 'plan_update',
      sessionId: SID,
      steps: [
        { text: 'Read the code', status: 'completed' },
        { text: 'Fix the bug', status: 'inProgress' },
        { text: 'Run the tests', status: 'pending' },
      ],
    })
    // An emptied list clears the panel; a subagent's list is not the session's plan
    expect(n({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'TodoWrite', input: { todos: [] } }] } })[1]).toEqual({
      type: 'plan_update', sessionId: SID, steps: [],
    })
    const sub = n({ type: 'assistant', parent_tool_use_id: 'a1', message: { content: [{ type: 'tool_use', id: 't3', name: 'TodoWrite', input: { todos } }] } })
    expect(sub.some((e) => e.type === 'plan_update')).toBe(false)
  })

  it('Read does not count as touching a file — it emits no files_touched (#185)', () => {
    const out = n({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu3', name: 'Read', input: { file_path: '/repo/src/a.ts' } }] },
    })
    expect(out.map((e) => e.type)).toEqual(['tool_call'])
  })

  /*
   * The Assistant's commands (#512, #2633): the screen re-reads the proposal lists and fills a worktree window by the call's
   * name and title, so a command run through the `centralu` tool must arrive as the command, and the record keeps the call.
   */
  it('a centralu call is summarized as the command it runs', () => {
    const out = n({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu9', name: 'mcp__centralu__centralu', input: { action: 'update_centralu', args: { action: 'check' } } }] },
    })
    expect(out[0]).toMatchObject({
      type: 'tool_call',
      summary: { tool: 'mcp__centralu__update_centralu', title: 'check', centralu: { tool: 'update_centralu', label: 'Centralu update' } },
      input: { action: 'update_centralu', args: { action: 'check' } },
    })
    expect(toolSummary('mcp__centralu__centralu', { action: 'propose_skill', args: '{"name":"a","content":"b"}' }).tool).toBe('mcp__centralu__propose_skill')
    // Its help, a name that is no command, and no name at all leave the card as the call
    for (const input of [{ action: 'help' }, { action: 'x__y' }, {}]) expect(toolSummary('mcp__centralu__centralu', input).tool).toBe('mcp__centralu__centralu')
    // Another server's tool of the same name is not Centralu's (#843: Codex already read the server)
    expect(toolSummary('mcp__other__centralu', { action: 'update_centralu' }).tool).toBe('mcp__other__centralu')
    expect(toolSummary('mcp__other__update_centralu', { action: 'check' }).title).toBe('mcp__other__update_centralu')
  })

  // A conversation from before #2633 holds calls of `centralu_run`, `{ command, args }`: it is no longer re-read as its command
  it('a centralu_run call of a conversation before #2633 stays the call, a Centralu one by its name', () => {
    expect(toolSummary('mcp__centralu__centralu_run', { command: 'propose_skill', args: { name: 'a' } })).toMatchObject({ tool: 'mcp__centralu__centralu_run', centralu: { tool: 'centralu_run' } })
  })

  // Nothing reads it and every card folds; the two adapters' guesses had drifted (#428)
  it('a summary carries no read-only guess', () => {
    expect(toolSummary('Read', { file_path: '/a.ts' })).not.toHaveProperty('readOnly')
  })

  it('tool_result decides ok: a read or a command that ran is, a command the person refused is not', () => {
    const results = (scenario: string) => recordedWhere(scenario, (m) => m.type === 'user' && JSON.stringify(m).includes('"tool_result"')).flatMap(n).filter((e) => e.type === 'tool_result')
    expect(results('tools')[0]).toMatchObject({ type: 'tool_result', callId: 'toolu_000001', ok: true, summary: '1\tThe sky is red.\n2\t' })
    // The scenario's own commands: a run on Windows also checks each file with `Test-Path`, read-only and run without asking
    const touches = new Set(
      recordedWhere('approval', (m) => m.type === 'assistant')
        .flatMap((m) => (m as unknown as { message: { content: { type: string; id?: string; input?: { command?: string } }[] } }).message.content)
        .filter((c) => c.type === 'tool_use' && /^touch /.test(c.input?.command ?? ''))
        .map((c) => c.id),
    )
    const approval = results('approval').filter((r) => touches.has((r as { callId: string }).callId))
    expect(approval.map((r) => (r as { ok: boolean }).ok)).toEqual([true, false, true, true])
    expect(approval[1]).toMatchObject({ summary: 'Denied by user' })
  })

  it("a command that exits with a code, and a Read of a file that is not there, are failed results in the tool's own words (recorded)", () => {
    const results = recordedWhere('tool-error', (m) => m.type === 'user' && JSON.stringify(m).includes('"tool_result"')).flatMap(n).filter((e) => e.type === 'tool_result')
    expect(results).toMatchObject([{ ok: false, summary: 'Exit code 3\nboom' }, { ok: false, summary: expect.stringContaining('File does not exist') }])
  })

  it("Centralu's own tools and an app's, as the CLI named them, are marked with what they did (recorded)", () => {
    const marks = (scenario: string) =>
      recordedWhere(scenario, (m) => m.type === 'assistant')
        .flatMap(n)
        .flatMap((e) => (e.type === 'tool_call' && e.summary.tool.startsWith('mcp__') ? [e.summary.centralu] : []))
    // These conversations were recorded with the tools before #2633: a tool that is gone is still Centralu's, by its name, with no label of its own
    expect(marks('centralu-agents')).toEqual([{ tool: 'recall' }, { tool: 'read_session', sessionId: 'ses-1' }, { tool: 'start_agent' }])
    // The mail actions that are still there keep their words; `inbox` is gone
    expect(marks('centralu-mail')).toEqual([{ tool: 'mail' }, { tool: 'mail', label: 'Sent mail' }])
    // An app call with app and tool beside the action, the shape before #2633, names no app
    expect(marks('mcp-app')).toEqual([{ tool: 'find_apps' }, { tool: 'app' }, { tool: 'app', label: 'Called an app' }])
  })

  it('a result of text blocks reads as its text on the card, not as their JSON (#843)', () => {
    const out = n({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu1',
            content: [{ type: 'text', text: 'Answer from the session' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aWJs' } }],
          },
        ],
      },
    })
    expect(out[0]).toMatchObject({ type: 'tool_result', summary: 'Answer from the session', output: 'Answer from the session' })
  })

  it('cuts a card at the same length as every other tool, and keeps the whole answer (#843)', () => {
    const long = 'x'.repeat(RESULT_SUMMARY_CHARS + 500)
    const out = n({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: long }] } })
    expect(out[0]).toMatchObject({ summary: long.slice(0, RESULT_SUMMARY_CHARS), output: long })
  })

  /*
   * An image carried in a tool result (#40). The measured shape (from a Read of an image file):
   * content: [{type:'image', source:{type:'base64', data, media_type}}]
   */
  it("a tool_result's image block becomes a message_image (recorded: a Read of a PNG)", () => {
    const [result] = recordedWhere('image', (m) => m.type === 'user' && JSON.stringify(m).includes('"tool_result"'))
    const out = n(result)
    // The tool line stays as-is (what actually ran), and the image comes out separately.
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: true, summary: '' })
    expect(out[1]).toMatchObject({ type: 'message_image', sessionId: 's1', mime: 'image/png', data: expect.stringMatching(/^iVBORw0KGgo/) })
    expect(out).toHaveLength(2)
  })

  it('an image that is too large explains why instead of rendering it', () => {
    // One byte over the ceiling an image read from disk is held to: the two ceilings are one (#843)
    const big = 'a'.repeat(Math.ceil(((IMAGE_MAX_BYTES + 1) * 4) / 3) + 4)
    const out = n({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'image', source: { type: 'base64', data: big, media_type: 'image/png' } }] },
        ],
      },
    })
    const img = out.find((e) => e.type === 'message_image')
    expect(img).toMatchObject({ data: '', note: 'too large (8.0 MB)' })
    const under = 'a'.repeat(Math.floor((IMAGE_MAX_BYTES * 4) / 3))
    const drawn = n({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'image', source: { type: 'base64', data: under, media_type: 'image/png' } }] }] },
    }).find((e) => e.type === 'message_image')
    expect(drawn).toMatchObject({ data: under })
  })

  it('a non-base64 image source becomes a visible failure (#58 — it used to vanish silently)', () => {
    const out = n({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'image', source: { type: 'url', url: 'https://x/y.png' } }] }],
      },
    })
    const img = out.find((e) => e.type === 'message_image')
    expect(img).toMatchObject({ data: '', note: expect.stringContaining('url') })
  })
})

describe('normalizing an approval request (input to the banner\'s judgment)', () => {
  it('Bash becomes command (in-place banner approval is possible)', () => {
    // The edit is asked too (the `edits` preset grants it later, in the session's cards); the command is the one that reaches the person
    const asked = recordedApprovals('tools').filter((x) => x.tool === 'Bash')
    expect(asked).toHaveLength(1)
    expect(approvalDetail(asked[0]!.tool, asked[0]!.input, '/p')).toEqual({ kind: 'command', command: 'touch tools-done.txt', cwd: '/p' })
  })

  it('Write/Edit become file_edit (a diff needs to be shown)', () => {
    const d = approvalDetail('Edit', { file_path: '/a.ts', new_string: 'const a = 1' }, '/p')
    expect(d).toMatchObject({ kind: 'file_edit', path: '/a.ts', diffPreview: '+const a = 1', multi: false })
  })

  it('an edit shows what it removes as well as what it adds, and a Write to no file is a new file (#843)', () => {
    const edit = approvalDetail('Edit', { file_path: '/a.ts', old_string: 'const a = 1\nconst b = 2', new_string: 'const a = 3' }, '/p')
    expect(edit).toMatchObject({ kind: 'file_edit', path: '/a.ts', diffPreview: '-const a = 1\n-const b = 2\n+const a = 3' })
    expect(edit).not.toHaveProperty('change')
    const created = approvalDetail('Write', { file_path: '/new.ts', content: 'x\n' }, '/p', true)
    expect(created).toMatchObject({ kind: 'file_edit', path: '/new.ts', diffPreview: '+x', change: 'add' })
  })

  it('a Write over a file says it replaces the whole file, and marks none of its lines as added (#843 review)', () => {
    const replaced = approvalDetail('Write', { file_path: '/old.ts', content: 'a\nb\n' }, '/p', false)
    expect(replaced).toMatchObject({ kind: 'file_edit', path: '/old.ts', diffPreview: '(replaces the whole file)\na\nb' })
    expect(replaced).not.toHaveProperty('change')
    // Not known in time: it says what it does without claiming either
    expect(approvalDetail('Write', { file_path: '/x.ts', content: 'a' }, '/p')).toMatchObject({ diffPreview: '(writes the whole file)\na' })
  })

  it('an edit card carries as much of its diff as a Codex one (#843)', () => {
    const d = approvalDetail('Write', { file_path: '/a.ts', content: 'y'.repeat(DIFF_PREVIEW_CHARS * 2) }, '/p')
    expect(d.kind === 'file_edit' && d.diffPreview.length).toBe(DIFF_PREVIEW_CHARS)
  })

  it('everything else becomes other', () => {
    expect(approvalDetail('WebFetch', { url: 'http://x' }, '/p').kind).toBe('other')
  })

  // A Bash call that turns the sandbox off is not a plain command card, so no list row answers it (#683)
  it('keeps a Bash call that runs outside the sandbox, and an edit that names no file says so', () => {
    expect(approvalDetail('Bash', { command: 'curl x', dangerouslyDisableSandbox: true }, '/p')).toEqual({
      kind: 'command', command: 'curl x', cwd: '/p', unsandboxed: true,
    })
    expect(approvalDetail('Edit', { new_string: 'x' }, '/p')).toMatchObject({ kind: 'file_edit', path: '(no path)' })
  })
})

describe('a limit (M0 finding: rate_limit_event)', () => {
  it('no event when allowed', () => {
    expect(n({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1786750200 } })).toEqual([])
  })

  /*
   * These three are all the SDK ever says ('allowed' | 'allowed_warning' | 'rejected'): a made-up status such as
   * 'blocked' would hide a `!== 'allowed'` check that also swallows `allowed_warning`.
   */
  it('a warning is not a limit — no event for allowed_warning', () => {
    // The run on 2.1.296, made while the account was near a limit (on 2.1.316's it was not, and the CLI said `allowed`)
    const warnings = recordedWhere('basic', (m) => m.type === 'rate_limit_event', 'claude-code-2.1.296')
    expect(warnings).not.toHaveLength(0)
    expect(warnings.every((w) => (w as unknown as { rate_limit_info: { status: string } }).rate_limit_info.status === 'allowed_warning')).toBe(true)
    expect(warnings.flatMap(n)).toEqual([])
  })

  it('rejected produces limit_reached, with the reset time converted to ISO', () => {
    const out = n({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1786750200, rateLimitType: 'five_hour' } })
    expect(out[0]).toMatchObject({ type: 'limit_reached', resumeAt: new Date(1786750200 * 1000).toISOString(), windowMins: 300 })
  })
})

describe('the result message (usage, context, completion)', () => {
  const RESULT = {
    type: 'result',
    subtype: 'success',
    total_cost_usd: 0.0078,
    modelUsage: {
      'claude-haiku-4-5-20251001': {
        inputTokens: 18, outputTokens: 186, cacheReadInputTokens: 54830,
        cacheCreationInputTokens: 697, contextWindow: 200000,
      },
    },
  }

  it('does not compute context usage from modelUsage (it accumulates, and would exceed the window)', () => {
    /*
     * `modelUsage` is a session-wide accumulation. Re-reading the cache adds to it every turn, so
     * summing it here makes the ratio run away the more turns pile up — measured as "context
     * 533%". What is currently in the window is known by the SDK's own `getContextUsage()`, which
     * the adapter asks and emits from.
     */
    expect(n(RESULT).find((e) => e.type === 'context_update')).toBeUndefined()
  })

  it('carries usage and cost', () => {
    // The run on 2.1.296, whose counts these are
    const [first] = recordedWhere('basic', (m) => m.type === 'result', 'claude-code-2.1.296')
    const cost = (first as unknown as { total_cost_usd: number }).total_cost_usd
    expect(n(first).find((e) => e.type === 'usage_update')).toMatchObject({ tokens: { inputTokens: 1176, outputTokens: 21, cacheReadTokens: 17575, cacheCreationTokens: 3512, costUsd: cost } })
  })

  it('a turn the CLI could not run (a model that does not exist) is an error with the CLI’s own words — its result says success and is_error', () => {
    const [failed] = recordedWhere('failed', (m) => m.type === 'result')
    expect(failed).toMatchObject({ subtype: 'success', is_error: true, terminal_reason: 'api_error' })
    expect(n(failed).at(-1)).toMatchObject({ type: 'error', error: { code: 'internal', message: expect.stringContaining('no-such-model-xyz') } })
    expect(n(failed).some((e) => e.type === 'turn_complete')).toBe(false)
  })

  /*
   * A single turn can involve more than one model (M4 D-5). Measured (an app-requested agent,
   * real Claude): the record panel showed "1.1k tokens" on every run, with log lines of 1108/13
   * and 1038/16, while the model actually seen in the CLI log (Opus) used 200/363 output tokens
   * against 24k-80k cache input tokens. The first entry in `modelUsage` was the small titling
   * model. The shape here is exactly that run — the small model arrives first.
   */
  it('usage sums every model in modelUsage — the main model\'s own share is not dropped even when the small model arrives first', () => {
    const u = n({
      ...RESULT,
      total_cost_usd: 0.4163,
      modelUsage: {
        'claude-haiku-4-5-20251001': {
          inputTokens: 1108, outputTokens: 13, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
          webSearchRequests: 0, costUSD: 0.0012, contextWindow: 200000, maxOutputTokens: 32000,
        },
        'claude-opus-4-7': {
          inputTokens: 9, outputTokens: 363, cacheReadInputTokens: 80412, cacheCreationInputTokens: 4213,
          webSearchRequests: 0, costUSD: 0.4151, contextWindow: 200000, maxOutputTokens: 32000,
        },
      },
    }).find((e) => e.type === 'usage_update')
    expect(u).toMatchObject({ tokens: { inputTokens: 1117, outputTokens: 376, cacheReadTokens: 80412, cacheCreationTokens: 4213, costUsd: 0.4163 } })
  })

  it('ends with turn_complete on success', () => {
    expect(recordedWhere('basic', (m) => m.type === 'result').map((r) => n(r).at(-1))).toEqual([
      { type: 'turn_complete', sessionId: SID },
      { type: 'turn_complete', sessionId: SID },
    ])
  })

  // No cheap real run ends this way (it needs a turn limit or a schema the model cannot meet), so these two are written by hand
  it('emits an error on failure', () => {
    const out = n({ ...RESULT, subtype: 'error_max_turns', is_error: true, result: 'max turns exceeded' })
    expect(out.at(-1)).toMatchObject({ type: 'error', error: { code: 'internal', message: 'max turns exceeded' } })
  })

  /*
   * A turn answered with a schema (M4 D-1, an app-requested agent). The fixture is a measured
   * ending (SDK 0.3.263, CLI 2.1.282, haiku): the model answered in text first, "Red and
   * yellow.", and the structured output existed only in this ending — `result` is that JSON as
   * text, `structured_output` is the value.
   */
  it('moves structured output to turn_complete.output — it is not in the text', () => {
    const out = n({ ...RESULT, result: '{"colors":["red","yellow"]}', structured_output: { colors: ['red', 'yellow'] } })
    expect(out.at(-1)).toEqual({ type: 'turn_complete', sessionId: SID, output: { colors: ['red', 'yellow'] } })
  })

  it('is an error when structured output never manages to match — not a blank ending, and carries the reason if there is one', () => {
    // The shape of a failed ending (sdk.d.ts SDKResultError): no `result`, only `errors`.
    const bare = n({ ...RESULT, subtype: 'error_max_structured_output_retries', is_error: true, errors: [] })
    expect(bare.at(-1)).toMatchObject({ type: 'error', error: { message: 'Turn failed: error_max_structured_output_retries' } })
    const said = n({ ...RESULT, subtype: 'error_max_structured_output_retries', is_error: true, errors: ['output did not match the schema'] })
    expect(said.at(-1)).toMatchObject({ type: 'error', error: { message: 'output did not match the schema' } })
  })
})

/*
 * The fixture is not made up — it is the actual message a probe observed. The observed ordering:
 * status:'compacting' → (39.1 seconds) → status:null (+compact_result) → compact_boundary
 */
describe('compaction — saying what is currently happening', () => {
  const statuses = (status: string | null) => recordedWhere('compact', (m) => m.type === 'system' && m.subtype === 'status' && m.status === status)

  it('reports activity when compaction starts (must be distinguishable from waiting for a response)', () => {
    expect(statuses('compacting').flatMap(n)).toEqual([{ type: 'activity', sessionId: SID, activity: 'compacting' }])
  })

  it('has no activity during an ordinary request, and none when compaction ends well (recorded: compact_result success)', () => {
    expect(statuses('requesting').flatMap(n)).toEqual(statuses('requesting').map(() => ({ type: 'activity', sessionId: SID, activity: null })))
    expect(statuses(null).flatMap(n)).toEqual([{ type: 'activity', sessionId: SID, activity: null }])
  })

  // A compaction the CLI refuses cannot be asked for cheaply (it needs a conversation too short to compact): written by hand

  it('does not swallow a compaction failure — records the reason as well', () => {
    const out = n({
      type: 'system',
      subtype: 'status',
      status: null,
      compact_result: 'failed',
      compact_error: 'Not enough messages to compact.',
    })
    expect(out).toEqual([
      { type: 'activity', sessionId: SID, activity: null },
      { type: 'compaction', sessionId: SID, failed: true, reason: 'Not enough messages to compact.' },
    ])
  })

  it('compact_boundary becomes a marker (Claude never had this marker until now)', () => {
    const boundary = recordedWhere('compact', (m) => m.type === 'system' && m.subtype === 'compact_boundary')
    // The counts are the run's own: the newest recording's, whichever version that is
    const meta = (boundary[0] as unknown as { compact_metadata: { pre_tokens: number; post_tokens: number } }).compact_metadata
    expect(meta.pre_tokens).toBeGreaterThan(meta.post_tokens)
    expect(boundary.flatMap(n)).toEqual([{ type: 'compaction', sessionId: SID, failed: false, before: meta.pre_tokens, after: meta.post_tokens, trigger: 'manual' }])
    // The tool's own at its threshold says so, which Centralu does not take for its compact (#1451); an automatic one needs a window to fill, so it is written by hand
    expect(n({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 900000, post_tokens: 20000 } })).toEqual([
      { type: 'compaction', sessionId: SID, failed: false, before: 900000, after: 20000, trigger: 'auto' },
    ])
  })
})

/**
 * After `/compact` the CLI writes the summary it feeds back as a user message whose `message.content` is a plain string, not a
 * list of blocks. A reader that called `.filter` on it threw inside the adapter's stream loop, and the adapter reported the whole
 * process as crashed: the marker arrived, then the turn failed with "(intermediate value) ?? []).filter is not a function".
 */
describe('a message whose content is words, not blocks (after /compact)', () => {
  const SUMMARY = 'This session is being continued from a previous conversation. Summary: the user asked for X, and Y was done.'
  const afterCompact = [
    { type: 'system', subtype: 'status', status: 'compacting' },
    { type: 'system', subtype: 'status', status: null, compact_result: 'success' },
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 25485, post_tokens: 3686, duration_ms: 39099 } },
    { type: 'user', message: { role: 'user', content: SUMMARY }, isSynthetic: true },
  ]

  it('the stream normalizer takes the whole sequence: the marker is kept, the summary makes no event, and nothing throws', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const events: NormalizedEvent[] = []
    for (const m of afterCompact) expect(() => events.push(...stream.push(sdk(m)))).not.toThrow()
    expect(events).toContainEqual({ type: 'compaction', sessionId: SID, failed: false, before: 25485, after: 3686, trigger: 'manual' })
    // The summary is for the model: nothing of it reaches the screen as a result or a message
    expect(events.map((e) => e.type)).not.toContain('tool_result')
    expect(JSON.stringify(events)).not.toContain('is being continued')
  })

  it('also with a subagent\'s user message, an empty string, and content that is neither a list nor words', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    for (const content of [SUMMARY, '', null, 7, { type: 'text', text: 'x' }]) {
      expect(() => stream.push(sdk({ type: 'user', message: { content } }))).not.toThrow()
      expect(() => stream.push(sdk({ type: 'user', parent_tool_use_id: 'agent1', message: { content } }))).not.toThrow()
      expect(() => stream.push(sdk({ type: 'assistant', message: { content } }))).not.toThrow()
    }
  })

  it('a list with something that is not a block in it is read for the blocks it has', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const events = stream.push(sdk({ type: 'user', message: { content: [null, 'words', { type: 'tool_result', tool_use_id: 'tu9', content: 'ok' }] } }))
    expect(events.map((e) => e.type)).toEqual(['tool_result'])
  })

  it("reads a tool result's content and a finished agent's report for the blocks they have, past one that is not", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
    const shot = stream.push(sdk({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [null, image] }] } }))
    expect(shot.map((e) => e.type)).toEqual(['tool_result', 'message_image'])
    const report = stream.push(
      sdk({
        type: 'user',
        tool_use_result: { status: 'completed', agentId: 'a1', content: [null, { type: 'text', text: 'All checked.' }] },
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'hand-back' }] },
      }),
    )
    expect(report).toEqual([expect.objectContaining({ type: 'tool_result', callId: 'tu2', output: expect.stringContaining('All checked.') })])
  })

  it('an assistant message of plain words is its text, as imported history reads it', () => {
    expect(n({ type: 'assistant', message: { content: 'All done.' } })).toEqual([
      { type: 'message_delta', sessionId: SID, role: 'assistant', text: 'All done.' },
    ])
  })

  it('a background agent\'s launch is told from the blocks, so words where the list should be is no launch', () => {
    const launch = { status: 'async_launched', agentId: 'a1' }
    expect(n({ type: 'user', tool_use_result: launch, message: { content: 'words' } })).toEqual([])
    expect(n({ type: 'user', tool_use_result: launch, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'launched' }] } })).toEqual([
      { type: 'tool_output_delta', sessionId: SID, callId: 'tu1', text: 'Running in the background\n' },
    ])
  })
})

describe('an unknown message is ignored silently', () => {
  it.each([
    { type: 'system', subtype: 'init' },
    { type: 'system', subtype: 'thinking_tokens' },
    { type: 'future_message_type' },
  ])('%o', (msg) => {
    expect(n(msg)).toEqual([])
  })
})

/**
 * Thinking that streamed is not repeated from the finished message (2026-09-30).
 *
 * Measured in a live session: a message that thought and then called a tool, with no text in between, stored
 * its thinking twice in one row ("...진행해보겠습니다.\n\n...진행해보겠습니다.\n\n") and showed it twice.
 * The thinking streamed as `thinking_delta`s, then the finished assistant message carried the same block, and
 * the only guard was `textStreamed`, which a message without text never set.
 */
describe('streamed thinking is not repeated from the finished message', () => {
  const THOUGHT = 'Looking at why the click did not register after the permission was granted.\n\n'
  const thinkingDelta = {
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: THOUGHT } },
  }
  const finished = {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: THOUGHT, signature: 'sig' },
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } },
      ],
    },
  }
  const reasoningText = (events: { type: string; text?: string }[]) =>
    events.filter((e) => e.type === 'reasoning_delta').map((e) => e.text ?? '').join('')

  it('a message that streamed its thinking and then called a tool shows that thinking once', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const events = [...stream.push(sdk(thinkingDelta)), ...stream.push(sdk(finished))]
    expect(reasoningText(events)).toBe(THOUGHT)
    expect(events.some((e) => e.type === 'tool_call')).toBe(true)
  })

  it('thinking that never streamed still comes out of the finished message', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    expect(reasoningText(stream.push(sdk(finished)))).toBe(THOUGHT)
  })

  it('the next message starts counting again, so its own unstreamed thinking is not lost', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk(thinkingDelta))
    stream.push(sdk(finished))
    expect(reasoningText(stream.push(sdk(finished)))).toBe(THOUGHT)
  })

  it('encrypted thinking, which streams only token estimates, does not count as streamed', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: 40 } },
    }))
    expect(reasoningText(stream.push(sdk(finished)))).toBe(THOUGHT)
  })
})

/*
 * A tool call is kept whole (#221). The card's summary stays as it was — a result's opening (`RESULT_SUMMARY_CHARS`), a
 * file edit's path — and the record goes in `output` and `input`.
 */
describe('the whole record of a tool call (#221)', () => {
  const resultOf = (content: unknown, extra: Record<string, unknown> = {}) =>
    n({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content }] }, ...extra })[0] as {
      summary: string
      output?: string
    }

  it('a result keeps its whole output, and the card still shows its opening', () => {
    const log = `${'compiling…\n'.repeat(300)}error TS2322: the conclusion is at the end`
    const result = resultOf(log)
    expect(log.length).toBeGreaterThan(RESULT_SUMMARY_CHARS)
    expect(result.summary).toBe(log.slice(0, RESULT_SUMMARY_CHARS))
    expect(result.output).toBe(log)
  })

  it('a result made of blocks keeps their text and a tool reference, and leaves the images out', () => {
    const result = resultOf([
      { type: 'text', text: 'first' },
      { type: 'image', source: { type: 'base64', data: 'aWJs', media_type: 'image/png' } },
      { type: 'text', text: 'second' },
      { type: 'tool_reference', tool_name: 'WebFetch' },
    ])
    expect(result.output).toBe('first\nsecond\n{"type":"tool_reference","tool_name":"WebFetch"}')
    expect(result.output).not.toContain('aWJs')
    // An image alone leaves nothing to keep
    expect(resultOf([{ type: 'image', source: { type: 'base64', data: 'aWJs', media_type: 'image/png' } }])).not.toHaveProperty('output')
  })

  it('a Write keeps its content and an Edit both sides, where the card has only the path', () => {
    const write = { file_path: '/repo/a.ts', content: 'export const a = 1\n'.repeat(50) }
    const edit = { file_path: '/repo/b.ts', old_string: 'old line', new_string: 'new line', replace_all: false }
    const out = n({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'w', name: 'Write', input: write },
          { type: 'tool_use', id: 'e', name: 'Edit', input: edit },
        ],
      },
    }).filter((e) => e.type === 'tool_call')
    expect(out).toMatchObject([
      { callId: 'w', summary: { title: 'Write: /repo/a.ts' }, input: write },
      { callId: 'e', summary: { title: 'Edit: /repo/b.ts' }, input: edit },
    ])
  })

  it('a finished foreground agent keeps its whole report, not the head the card shows', () => {
    const report = `## Findings\n\n${'A long paragraph of the report. '.repeat(100)}\n\nThe conclusion is at the end.`
    const result = resultOf([{ type: 'text', text: `[Subagent hand-back] The text below is the final report…\n\n${report}` }], {
      tool_use_result: { status: 'completed', agentId: 'a1', content: [{ type: 'text', text: report }], totalToolUseCount: 3, totalDurationMs: 4000 },
    })
    expect(result.summary).toBe(`3 tool uses · 4s\n\n${report}`.slice(0, RESULT_SUMMARY_CHARS))
    expect(result.output).toBe(`3 tool uses · 4s\n\n${report}`)
  })

  it('a finished background agent keeps its whole report, which its task_notification carries in summary', () => {
    const report = `${'The background agent reports at length. '.repeat(20)}Done.`
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'bg', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] },
      tool_use_result: { status: 'async_launched', agentId: 'a2' },
    }))
    const [done] = stream.push(sdk({
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'bg',
      status: 'completed',
      summary: report,
      usage: { tool_uses: 2, duration_ms: 9000 },
    })) as { summary: string; output?: string }[]
    expect(done?.summary).toBe(`2 tool uses · 9s\n\n${report}`.slice(0, RESULT_SUMMARY_CHARS))
    expect(done?.output).toBe(`2 tool uses · 9s\n\n${report}`)
  })

  describe('an ending its launch card already says leaves no line of its own (#2233)', () => {
    const running = () => {
      const stream = new ClaudeStreamNormalizer(SID)
      stream.push(sdk({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'bg', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] },
        tool_use_result: { status: 'async_launched', agentId: 'a2' },
      }))
      stream.push(sdk({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a2', task_type: 'local_agent', description: 'review the diff' }, { task_id: 'sh', task_type: 'local_bash', description: 'npm test' }] }))
      stream.push(sdk({ type: 'system', subtype: 'task_started', task_id: 'a2', tool_use_id: 'bg', task_type: 'local_agent' }))
      return stream
    }
    const lines = (events: NormalizedEvent[]) => events.flatMap((e) => (e.type === 'notice' ? [e.text] : []))

    it('a process that goes away closes the agent’s card with the reason and says nothing more of it; a shell, which has no card, still has its line', () => {
      const out = running().release('The session ended')
      expect(out.filter((e) => e.type === 'tool_result')).toMatchObject([{ callId: 'bg', ok: false, summary: 'The session ended' }])
      expect(lines(out)).toEqual(['Background shell "npm test" stopped: Ended with the session process'])
      expect(out.find((e) => e.type === 'background_tasks')).toMatchObject({ ended: [{ id: 'a2', status: 'stopped' }, { id: 'sh', status: 'stopped' }] })
    })

    it('a failed agent’s own notification closes the card with its report, and the line that said the same is not written; a failed shell’s is', () => {
      const stream = running()
      const shell = stream.push(sdk({ type: 'system', subtype: 'task_notification', task_id: 'sh', status: 'failed', summary: 'exit code 1' }))
      expect(lines(shell)).toEqual(['Background shell "npm test" failed: exit code 1'])
      const out = stream.push(sdk({ type: 'system', subtype: 'task_notification', task_id: 'a2', tool_use_id: 'bg', status: 'failed', summary: 'It hit a wall' }))
      expect(out.filter((e) => e.type === 'tool_result')).toMatchObject([{ callId: 'bg', ok: false }])
      expect(lines(out)).toEqual([])
    })
  })
})

describe('unmapped message types (#58)', () => {
  const unmappedLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('unmapped message type'))

  it('says a type nothing maps once per session in host.log, and nothing for known types', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const one = new ClaudeStreamNormalizer('aaaaaaaa-1')
      // A type nothing maps is said once however often it comes (the CLI sends `tool_use_summary` and `memory_recall` only when asked to, and no cheap run records them: hand-written messages)
      one.push(sdk({ type: 'system', subtype: 'memory_recall', mode: 'select', memories: [] }))
      one.push(sdk({ type: 'system', subtype: 'memory_recall', mode: 'select', memories: [] }))
      one.push(sdk({ type: 'tool_use_summary', summary: 'Read 3 files' }))
      // Mapped, and ignored on purpose: no line
      one.push(sdk({ type: 'system', subtype: 'init', session_id: 'x' }))
      one.push(sdk({ type: 'system', subtype: 'task_started', task_id: 't' }))
      one.push(sdk({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } }))
      one.push(sdk({ type: 'conversation_reset', new_conversation_id: 'c1', trigger: 'clear' }))
      // Another session has not said it yet
      new ClaudeStreamNormalizer('bbbbbbbb-2').push(sdk({ type: 'system', subtype: 'memory_recall', mode: 'select', memories: [] }))
      expect(unmappedLines(spy)).toEqual([
        '[claude] aaaaaaaa unmapped message type: system/memory_recall',
        '[claude] aaaaaaaa unmapped message type: tool_use_summary',
        '[claude] bbbbbbbb unmapped message type: system/memory_recall',
      ])
    } finally {
      spy.mockRestore()
    }
  })

  /*
   * #2291: three types the CLI sends in nearly every session (measured on 2.1.296 and 2.1.316) were said once per session in host.log with
   * nothing on screen to show for it. Each is ignored on purpose now; the recordings are the proof that nothing is lost, as what each
   * says is carried by another message.
   */
  describe('the types ignored on purpose', () => {
    const ignored = ['system/commands_changed', 'command_lifecycle', 'system/permission_denied']
    const typeOf = (m: { type?: string; subtype?: string }) => (m.subtype ? `${m.type}/${m.subtype}` : String(m.type))

    it('a whole session that holds all three says nothing in host.log, and the three types are in the recordings', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const sent = [...recordedMessages('permission-denied'), ...recordedMessages('basic', 'claude-code-2.1.296')]
        const held = new Set(sent.map((m) => typeOf(m as { type?: string; subtype?: string })))
        for (const type of ignored) expect(held.has(type), `the recordings hold no ${type}`).toBe(true)
        const stream = new ClaudeStreamNormalizer('cccccccc-1')
        for (const m of sent) stream.push(sdk(m))
        expect(unmappedLines(spy)).toEqual([])
      } finally {
        spy.mockRestore()
      }
    })

    it('makes no event of them', () => {
      const sent = [...recordedMessages('permission-denied'), ...recordedMessages('basic', 'claude-code-2.1.296')].filter((m) => ignored.includes(typeOf(m as { type?: string; subtype?: string })))
      expect(sent.length).toBeGreaterThan(3)
      expect(sent.flatMap((m) => normalizeMessage(sdk(m), SID))).toEqual([])
    })

    // The reason `system/permission_denied` needs no card of its own: what the person sees of a denied call is its tool card, ended failed
    it('a call the CLI denied without asking ends its card failed with the words it gave the model, so the denial says nothing more', () => {
      const sent = recordedMessages('permission-denied')
      const denied = sent.find((m) => typeOf(m as { type?: string; subtype?: string }) === 'system/permission_denied') as unknown as { tool_use_id: string; message: string }
      const stream = new ClaudeStreamNormalizer(SID)
      const events = sent.flatMap((m) => stream.push(sdk(m)))
      const results = events.filter((e) => e.type === 'tool_result')
      expect(results).toMatchObject([{ callId: denied.tool_use_id, ok: false }])
      expect(JSON.stringify(results)).toContain(denied.message.slice(0, 60))
      // The turn went on and ended, the denial being a result for the model to answer
      expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
    })
  })
})

/**
 * What the CLI tells its own user (#304). The payloads marked "measured" are copied from a probe through SDK 0.3.263
 * and the installed CLI 2.1.289 (haiku, a temp folder, 2026-10-04); the refusal pair could not be triggered and uses
 * the shapes in sdk.d.ts.
 */
describe('resets, notices, retries and refusals (#304)', () => {
  const launched = { model: 'opus', effort: 'high', verbosity: null, serviceTier: null }

  it("/clear's conversation_reset becomes a reset marker (measured)", () => {
    expect(
      n({
        type: 'conversation_reset',
        new_conversation_id: '0e609cab-8f4e-4471-96e8-b142bec4e95e',
        trigger: 'clear',
        user_message_uuid: 'de3a1e0f-4dcc-4c3a-9889-f3db12a80bb6',
        timestamp: '2026-10-04T14:43:18.593Z',
        session_id: '19eced5a-7d55-4c54-a769-012c0c990d73',
      }),
    ).toEqual([{ type: 'conversation_reset', sessionId: SID, trigger: 'clear' }])
  })

  it("a hook's block reason becomes a notice, and an info-level line the CLI hides stays hidden (measured)", () => {
    const content =
      'UserPromptSubmit operation blocked by hook:\n[node /tmp/cc304/block-hook.mjs]: Prompts containing BLOCKME are not allowed here.\n\nOriginal prompt: BLOCKME reply with ok'
    expect(n({ type: 'system', subtype: 'informational', content, level: 'warning', prevent_continuation: true })).toEqual([
      { type: 'notice', sessionId: SID, level: 'warning', text: content, from: 'Claude Code', label: 'hook', audience: 'you' },
    ])
    expect(n({ type: 'system', subtype: 'informational', content: 'transcript-only detail', level: 'info' })).toEqual([])
    expect(n({ type: 'system', subtype: 'informational', content: 'Tip: try /compact', level: 'suggestion' })).toEqual([
      { type: 'notice', sessionId: SID, level: 'info', text: 'Tip: try /compact', from: 'Claude Code', label: 'notice' },
    ])
  })

  it("a notification becomes a notice at its urgency, except the compaction error the failure marker already says", () => {
    expect(
      n({ type: 'system', subtype: 'notification', key: 'fast-mode-overage-rejected', text: 'Fast mode disabled · usage credits not available', priority: 'immediate', color: 'error' }),
    ).toEqual([{ type: 'notice', sessionId: SID, level: 'error', text: 'Fast mode disabled · usage credits not available', from: 'Claude Code', label: 'notice' }])
    expect(n({ type: 'system', subtype: 'notification', key: 'k', text: 'Model access restricted', priority: 'high', color: 'warning' })).toEqual([
      { type: 'notice', sessionId: SID, level: 'warning', text: 'Model access restricted', from: 'Claude Code', label: 'notice' },
    ])
    expect(
      n({ type: 'system', subtype: 'notification', key: 'error-compacting-conversation', text: 'Error compacting conversation', priority: 'immediate', color: 'error' }),
    ).toEqual([])
  })

  it('api_retry shows retrying once per episode and puts the previous activity back when output flows (measured shape)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const stream = new ClaudeStreamNormalizer(SID)
      const activity = (msg: unknown) => stream.push(sdk(msg)).filter((e) => e.type === 'activity')
      expect(activity({ type: 'system', subtype: 'status', status: 'requesting' })).toEqual([{ type: 'activity', sessionId: SID, activity: null }])
      const retry = (attempt: number) => ({
        type: 'system', subtype: 'api_retry', attempt, max_retries: 2, retry_delay_ms: 556, error_status: 529, error: 'overloaded',
      })
      expect(activity(retry(1))).toEqual([{ type: 'activity', sessionId: SID, activity: 'retrying' }])
      expect(activity(retry(2))).toEqual([])
      expect(activity({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } })).toEqual([
        { type: 'activity', sessionId: SID, activity: null },
      ])
      // Once is enough: the next chunk changes nothing
      expect(activity({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } })).toEqual([])
      expect(spy.mock.calls.map((c) => c.join(' '))).toContain('[claude] s1 retrying after: 529 overloaded (attempt 2/2 in 556ms)')
    } finally {
      spy.mockRestore()
    }
  })

  it('a session-scoped refusal fallback says why and reports the model the CLI switched to', () => {
    const stream = new ClaudeStreamNormalizer(SID, () => launched)
    const out = stream.push(sdk({
      type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction: 'retry', scope: 'session',
      original_model: 'claude-opus-4-8', fallback_model: 'claude-sonnet-4-6', request_id: 'req_1', content: '',
    }))
    expect(out).toEqual([
      { type: 'notice', sessionId: SID, level: 'warning', text: 'claude-opus-4-8 declined to answer, so Claude Code switched this session to claude-sonnet-4-6', from: 'Claude Code', label: 'model switch' },
      { type: 'settings_changed', sessionId: SID, model: 'claude-sonnet-4-6', effort: 'high', verbosity: null, serviceTier: null, by: 'tool' },
    ])
  })

  it("a subagent's refusal fallback leaves the session's model alone", () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const stream = new ClaudeStreamNormalizer(SID, () => launched)
      expect(
        stream.push(sdk({
          type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction: 'retry', scope: 'local',
          original_model: 'claude-opus-4-8', fallback_model: 'claude-sonnet-4-6', request_id: null, content: 'x',
        })),
      ).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it("a refusal with no fallback becomes the failed turn's message, or a notice if the turn did not fail", () => {
    const refused = {
      type: 'system', subtype: 'model_refusal_no_fallback', original_model: 'claude-opus-4-8', request_id: null,
      api_refusal_category: 'cyber', api_refusal_explanation: null, content: '',
    }
    const failing = new ClaudeStreamNormalizer(SID)
    expect(failing.push(sdk(refused))).toEqual([])
    const ended = failing.push(sdk({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: refused', modelUsage: {} }))
    expect(ended).toEqual([
      { type: 'error', sessionId: SID, error: { code: 'internal', message: 'The model declined to answer (cyber)', retryable: true } },
    ])

    const quiet = new ClaudeStreamNormalizer(SID)
    quiet.push(sdk({ ...refused, api_refusal_explanation: 'This request looks like malware development.' }))
    expect(quiet.push(sdk({ type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {} }))).toEqual([
      { type: 'notice', sessionId: SID, level: 'warning', text: 'This request looks like malware development.', from: 'Claude Code', label: 'refusal' },
      { type: 'turn_complete', sessionId: SID },
    ])
    // Said once: the next turn's result is its own
    expect(quiet.push(sdk({ type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {} }))).toEqual([
      { type: 'turn_complete', sessionId: SID },
    ])
  })

  it('an API error the CLI writes as an assistant message is no bubble, and is said even if the turn then succeeds (#2050)', () => {
    // A failed turn is the recorded `failed` scenario (replay.test.ts); a turn that goes on after one is not recorded
    const n = new ClaudeStreamNormalizer(SID)
    const synthetic = {
      type: 'assistant', parent_tool_use_id: null, error: 'max_output_tokens',
      message: { id: 'm1', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Output limit hit' }] },
    }
    expect(n.push(sdk(synthetic)).filter((e) => e.type === 'message_delta')).toEqual([])
    expect(n.push(sdk({ type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {} }))).toEqual([
      { type: 'notice', sessionId: SID, level: 'warning', text: 'Output limit hit', from: 'Claude Code', label: 'api-error' },
      { type: 'turn_complete', sessionId: SID },
    ])
    // A failed result keeps its own reason, and a process that ends before the result takes the words along
    n.push(sdk(synthetic))
    expect(n.push(sdk({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Reached max turns'], modelUsage: {} }))).toEqual([
      { type: 'error', sessionId: SID, error: { code: 'internal', message: 'Reached max turns', retryable: true } },
    ])
    n.push(sdk(synthetic))
    n.release('gone')
    expect(n.push(sdk({ type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {} }))).toEqual([{ type: 'turn_complete', sessionId: SID }])
  })
})

/*
 * Prompt cache accounting (docs/agent-host/prompt-cache.md): one `request` per model request. The CLI can send one response as
 * several assistant messages, one per content block, each repeating the response's usage under the same message id.
 */
describe('a model request, for prompt cache accounting', () => {
  const usage = { input_tokens: 9, output_tokens: 40, cache_read_input_tokens: 80_412, cache_creation_input_tokens: 4_213 }
  const block = (id: string, content: unknown[], extra: Record<string, unknown> = {}) => ({
    type: 'assistant',
    ...extra,
    message: { id, role: 'assistant', content, usage },
  })
  const requests = (events: NormalizedEvent[]) => events.flatMap((e) => (e.type === 'usage_update' && e.request ? [e.request] : []))

  it('is carried once per message id, however many messages repeat it', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const out = [
      ...stream.push(sdk(block('msg_1', [{ type: 'thinking', thinking: '' }]))),
      ...stream.push(sdk(block('msg_1', [{ type: 'text', text: 'Reading it.' }]))),
      ...stream.push(sdk(block('msg_1', [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/a' } }]))),
      ...stream.push(sdk(block('msg_2', [{ type: 'text', text: 'Done.' }]))),
    ]
    expect(requests(out)).toEqual([
      { inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 },
      { inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 },
    ])
  })

  it("counts a subagent's requests too, without its tokens taking the parent's reading", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk(block('msg_parent', [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { prompt: 'look' } }])))
    const sub = {
      type: 'assistant',
      parent_tool_use_id: 'tu1',
      message: { id: 'msg_sub', role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 21_000 } },
    }
    const out = stream.push(sdk(sub))
    // Named by the call that launched it, so its own prompt and cache are judged apart from the parent's
    expect(requests(out)).toEqual([{ inputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 21_000, agent: 'tu1' }])
    // The reading is still the parent's: the subagent's 21k write is not what the session's figures show
    const reading = out.find((e) => e.type === 'usage_update')
    expect(reading).toMatchObject({ tokens: { inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 } })
    // Repeats of the same subagent message are not counted again
    expect(requests(stream.push(sdk(sub)))).toEqual([])
  })

  it('carries the model that served the request, so the history keys by it and not by the session setting', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const withModel = (id: string, model?: string) => ({ type: 'assistant', message: { id, role: 'assistant', content: [], usage, ...(model ? { model } : {}) } })
    expect(requests(stream.push(sdk(withModel('m1', 'claude-haiku-5-5'))))[0]?.model).toBe('claude-haiku-5-5')
    expect(requests(stream.push(sdk(withModel('m2'))))[0]?.model).toBeUndefined()
  })

  it('says how long its write stays cached, from the API split of the write', () => {
    const withSplit = (id: string, split: Record<string, number>) => ({
      type: 'assistant',
      message: { id, role: 'assistant', content: [], usage: { ...usage, cache_creation: split } },
    })
    const stream = new ClaudeStreamNormalizer(SID)
    const ttl = (id: string, split: Record<string, number>) => requests(stream.push(sdk(withSplit(id, split))))[0]?.cacheTtl
    expect(ttl('m1h', { ephemeral_1h_input_tokens: 4_213, ephemeral_5m_input_tokens: 0 })).toBe('1h')
    expect(ttl('m5m', { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 4_213 })).toBe('5m')
    // Wrote nothing, or no split: the lifetime is not known from this request
    expect(ttl('none', { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 })).toBeUndefined()
  })

  it("keeps the session's reading running mid-turn: the last result's total plus each request since (#843)", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const tokensOf = (events: NormalizedEvent[]) => events.find((e) => e.type === 'usage_update')
    stream.push(sdk({
      type: 'result',
      subtype: 'success',
      total_cost_usd: 0.5,
      modelUsage: { m: { inputTokens: 100, outputTokens: 1_000, cacheReadInputTokens: 2_000_000, cacheCreationInputTokens: 50_000 } },
    }))
    const first = [...stream.push(sdk(block('msg_1', [{ type: 'text', text: 'a' }]))), ...stream.push(sdk(block('msg_1', [{ type: 'text', text: 'b' }])))]
    expect(first.filter((e) => e.type === 'usage_update').map((e) => (e as { tokens: unknown }).tokens)).toEqual([
      { inputTokens: 109, outputTokens: 1_040, cacheReadTokens: 2_080_412, cacheCreationTokens: 54_213, costUsd: 0.5 },
      // The same request repeated by a second message of one response is not counted again
      { inputTokens: 109, outputTokens: 1_040, cacheReadTokens: 2_080_412, cacheCreationTokens: 54_213, costUsd: 0.5 },
    ])
    expect(tokensOf(stream.push(sdk(block('msg_2', []))))).toMatchObject({ tokens: { cacheReadTokens: 2_160_824 } })
    // The next result is the process's total again, and the requests since start over from it
    stream.push(sdk({ type: 'result', subtype: 'success', modelUsage: { m: { inputTokens: 200, outputTokens: 2_000, cacheReadInputTokens: 3_000_000, cacheCreationInputTokens: 60_000 } } }))
    expect(tokensOf(stream.push(sdk(block('msg_3', []))))).toMatchObject({ tokens: { inputTokens: 209, cacheReadTokens: 3_080_412 } })
  })

  it('reads a count that is not a number as 0, not NaN (#843)', () => {
    const out = n({ type: 'assistant', message: { id: 'm', content: [], usage: { input_tokens: 'many', output_tokens: { n: 1 }, cache_read_input_tokens: 5 } } })
    expect(out.find((e) => e.type === 'usage_update')).toMatchObject({
      tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 5, cacheCreationTokens: 0 },
    })
  })

  it("carries a streamed response's output count, which only its message_delta brings (#2135, recorded)", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const recorded = recordedMessages('files')
    const out = recorded.flatMap((m) => stream.push(m))
    // Recorded: two responses whose assistant messages carry 8 and 5 output tokens (the stream's start), and whose
    // message_delta says 395 and 430; the turn's result says 825
    const outputs = requests(out).map((r) => r.outputTokens)
    expect(outputs).toEqual([395, 430])
    const result = recorded.find((m) => m.type === 'result') as { usage?: { output_tokens?: number } } | undefined
    expect(outputs.reduce((a, b) => a! + b!, 0)).toBe(result?.usage?.output_tokens)
    // Still one request per response, with its input as the assistant messages carried it
    expect(requests(out).every((r) => r.inputTokens > 0 || r.cacheReadTokens > 0)).toBe(true)
  })

  it('lets a held request go without output when its stream stops before message_delta (#2135)', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const start = (id: string) => sdk({ type: 'stream_event', event: { type: 'message_start', message: { id, usage: { output_tokens: 1 } } } })
    stream.push(start('msg_a'))
    // Held, not carried yet: its output count has not come
    expect(requests(stream.push(sdk(block('msg_a', [{ type: 'text', text: 'Part' }]))))).toEqual([])
    // The next response starts with no message_delta for the first: the first goes, without output
    expect(requests(stream.push(start('msg_b')))).toEqual([{ inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 }])
    stream.push(sdk(block('msg_b', [{ type: 'text', text: 'More' }])))
    // The turn ends (stopped) with msg_b still held: it goes before the result's own reading
    const ended = stream.push(sdk({ type: 'result', subtype: 'error_during_execution', modelUsage: {} }))
    expect(requests(ended)).toEqual([{ inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 }])
    // A message_delta that comes after it was let go adds nothing
    expect(requests(stream.push(sdk({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 50 } } })))).toEqual([])
  })

  it('lets a held request go when the process ends mid-stream, and a message_delta of another stream does not take it (#2135)', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const start = (id: string) => sdk({ type: 'stream_event', event: { type: 'message_start', message: { id, usage: { output_tokens: 1 } } } })
    stream.push(start('msg_a'))
    stream.push(sdk(block('msg_a', [{ type: 'text', text: 'Part' }])))
    // A new stream's delta is not msg_a's: msg_a goes without output at that stream's start, and the delta finds nothing held
    expect(requests(stream.push(start('msg_b')))).toHaveLength(1)
    expect(requests(stream.push(sdk({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 70 } } })))).toEqual([])
    // msg_c is held when the process dies (no delta, no result): the release still counts it
    stream.push(start('msg_c'))
    stream.push(sdk(block('msg_c', [{ type: 'text', text: 'Cut' }])))
    expect(requests(stream.release('process lost'))).toEqual([{ inputTokens: 9, cacheReadTokens: 80_412, cacheCreationTokens: 4_213 }])
    expect(requests(stream.release('again'))).toEqual([])
  })

  it("is not carried by the turn's result, which is a running total", () => {
    const stream = new ClaudeStreamNormalizer(SID)
    const out = stream.push(sdk({
      type: 'result',
      subtype: 'success',
      modelUsage: { m: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 10, cacheCreationInputTokens: 10 } },
    }))
    expect(out.some((e) => e.type === 'usage_update')).toBe(true)
    expect(requests(out)).toEqual([])
  })
})

/*
 * Claude Code's task tools as the plan (#843): TaskCreate/TaskUpdate rather than TodoWrite (task-plan.ts). Shapes from transcripts (CLI 2.1.223): a TaskCreate's id comes only with
 * its result, in `tool_use_result.task` and in the text.
 */
describe("Claude Code's task list as the session's plan (#843)", () => {
  const use = (id: string, name: string, input: unknown, extra: Record<string, unknown> = {}) => ({
    type: 'assistant', ...extra, message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] },
  })
  const result = (id: string, text: string, record?: unknown, extra: Record<string, unknown> = {}) => ({
    type: 'user', ...extra, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, ...(record ? { tool_use_result: record } : {}),
  })
  const plans = (events: NormalizedEvent[]) => events.flatMap((e) => (e.type === 'plan_update' ? [e.steps] : []))

  it('creates tasks from their results, and follows their updates', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    expect(plans(stream.push(sdk(use('c1', 'TaskCreate', { subject: 'Read the code', description: 'd' }))))).toEqual([])
    expect(plans(stream.push(sdk(result('c1', 'Task #1 created successfully: Read the code', { task: { id: '1', subject: 'Read the code' } }))))).toEqual([
      [{ text: 'Read the code', status: 'pending' }],
    ])
    stream.push(sdk(use('c2', 'TaskCreate', { subject: 'Fix the bug', description: 'd' })))
    // Without the record (a message carrying several results), the id is read from the text
    expect(plans(stream.push(sdk(result('c2', 'Task #2 created successfully: Fix the bug'))))).toEqual([
      [{ text: 'Read the code', status: 'pending' }, { text: 'Fix the bug', status: 'pending' }],
    ])
    stream.push(sdk(use('u1', 'TaskUpdate', { taskId: '1', status: 'completed' })))
    stream.push(sdk(use('u2', 'TaskUpdate', { taskId: '2', status: 'in_progress' })))
    const updated = [...stream.push(sdk(result('u1', 'Updated task #1 status'))), ...stream.push(sdk(result('u2', 'Updated task #2 status')))]
    expect(plans(updated).at(-1)).toEqual([{ text: 'Read the code', status: 'completed' }, { text: 'Fix the bug', status: 'inProgress' }])
    stream.push(sdk(use('u3', 'TaskUpdate', { taskId: '1', status: 'deleted' })))
    expect(plans(stream.push(sdk(result('u3', 'Updated task #1 deleted'))))).toEqual([[{ text: 'Fix the bug', status: 'inProgress' }]])
  })

  it('takes a TaskList as the whole list, and ignores a failed call and a subagent', () => {
    const stream = new ClaudeStreamNormalizer(SID)
    stream.push(sdk(use('l1', 'TaskList', {})))
    expect(plans(stream.push(sdk(result('l1', '#1 [completed] A', { tasks: [{ id: '1', subject: 'A', status: 'completed', blockedBy: [] }, { id: '2', subject: 'B', status: 'pending', blockedBy: [] }] }))))).toEqual([
      [{ text: 'A', status: 'completed' }, { text: 'B', status: 'pending' }],
    ])
    stream.push(sdk(use('u1', 'TaskUpdate', { taskId: '2', status: 'completed' })))
    expect(plans(stream.push(sdk({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'Task not found', is_error: true }] } })))).toEqual([])
    stream.push(sdk(use('s1', 'TaskCreate', { subject: 'Sub', description: 'd' }, { parent_tool_use_id: 'agent' })))
    expect(plans(stream.push(sdk(result('s1', 'Task #3 created successfully: Sub', { task: { id: '3', subject: 'Sub' } }, { parent_tool_use_id: 'agent' }))))).toEqual([])
  })
})
