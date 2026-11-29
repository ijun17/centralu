import { describe, expect, it, vi } from 'vitest'
import { approvalDetailFrom, toCodexDecision } from './approvals.js'
import { asObj } from '../../json-value.js'
import { CodexChildTracker } from './child-tracker.js'
import { fileChangesOf } from './items.js'
import { CompactionMarks, normalizeNotification } from './normalize.js'
import { __resetWarningsForTest, CodexRequestInputs } from './token-readings.js'
import { recordedNotifications, recordedServerRequests } from './recorded.test-helpers.js'

/**
 * A-2 contract tests. The fixtures are trimmed-down versions of protocol output **actually
 * recorded** during the M0 spike (docs/spikes/m0-findings.md). They must run without a real
 * process so CI can use them.
 *
 * Where a case can be had from a real run, the test takes the notification from the recordings of the real app-server
 * (`real`, #1498) instead of a line written by hand. What stays written by hand is a case no cheap real run produces
 * (a plan, an MCP call, a limit being hit, a child agent, a malformed value) or a variation on a recorded one; each says so.
 */

const S = 'sess-1'
const n = (method: string, params?: unknown) => normalizeNotification(S, { method, params })

/** A value inside what the app-server sent, by a dotted path */
const dig = (v: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v)
/** The first notification of `method` that the real app-server sent in the recorded `scenario` and `pick` accepts, and what the adapter makes of it */
function real(scenario: string, method: string, pick: (params: unknown) => boolean = () => true) {
  const found = recordedNotifications(scenario, method).find((r) => pick(r.params))
  if (!found) throw new Error(`no ${method} in the ${scenario} recording`)
  return { params: found.params, out: n(found.method, found.params) }
}

describe('streaming and tool calls', () => {
  it('an agentMessage delta → message_delta that names its item, so the host can tell one message from the next (#212)', () => {
    const { params, out } = real('basic', 'item/agentMessage/delta')
    expect(out).toEqual([{ type: 'message_delta', sessionId: S, role: 'assistant', text: 'hello', messageId: dig(params, 'itemId') }])
  })

  it('a completed agentMessage closes with an empty chunk that names it, whether it was the words before a tool call or the final answer', () => {
    for (const phase of ['commentary', 'final_answer']) {
      const { params, out } = real('approval', 'item/completed', (p) => dig(p, 'item.type') === 'agentMessage' && dig(p, 'item.phase') === phase)
      expect(out).toEqual([{ type: 'message_delta', sessionId: S, role: 'assistant', text: '', messageId: dig(params, 'item.id') }])
    }
  })

  /*
   * Reasoning summary (measured for #58). This stream only arrives when model_reasoning_summary
   * is turned on in the thread settings, and the measured shape is {itemId, delta, summaryIndex}.
   * The full summary text on the completed item is not emitted — it is text that already
   * streamed through the deltas.
   */
  it('reasoning summaryTextDelta → reasoning_delta', () => {
    const { params, out } = real('approval', 'item/reasoning/summaryTextDelta')
    expect(out).toEqual([{ type: 'reasoning_delta', sessionId: S, text: dig(params, 'delta') }])
  })

  // Hand-written for the second paragraph: every recorded reasoning has one paragraph (summaryIndex 0 only)
  it('from the second paragraph on, the boundary becomes a blank line — there is nothing before the first paragraph', () => {
    expect(real('approval', 'item/reasoning/summaryPartAdded').out).toEqual([])
    expect(n('item/reasoning/summaryPartAdded', { itemId: 'rs-1', summaryIndex: 1 })).toEqual([
      { type: 'reasoning_delta', sessionId: S, text: '\n\n' },
    ])
  })

  it('the reasoning item on completed stays silent too (it would duplicate the delta)', () => {
    expect(real('approval', 'item/completed', (p) => dig(p, 'item.type') === 'reasoning').out).toEqual([])
  })

  /*
   * Plan progress (measured for #58, 2026-08-26). Measured shape: a full snapshot every time,
   * {threadId, turnId, explanation: null, plan: [{step, status}]}. A plan never arrives as an
   * item — this notification is the only path to the screen.
   */
  it('turn/plan/updated → plan_update (the snapshot, unchanged)', () => {
    expect(
      n('turn/plan/updated', {
        threadId: 't', turnId: 'u', explanation: null,
        plan: [
          { step: 'Set up', status: 'completed' },
          { step: 'Run the command', status: 'inProgress' },
          { step: 'Report', status: 'pending' },
        ],
      }),
    ).toEqual([
      {
        type: 'plan_update', sessionId: S,
        steps: [
          { text: 'Set up', status: 'completed' },
          { text: 'Run the command', status: 'inProgress' },
          { text: 'Report', status: 'pending' },
        ],
      },
    ])
  })

  it('an unknown plan status folds to pending — progress display must not die outright over one new status value', () => {
    const out = n('turn/plan/updated', { plan: [{ step: 'X', status: 'blocked?' }] })
    expect(out[0]).toMatchObject({ steps: [{ text: 'X', status: 'pending' }] })
  })

  it('an emptied plan clears the panel, as Claude’s emptied todo list does; a notification with no plan says nothing', () => {
    expect(n('turn/plan/updated', { plan: [] })).toEqual([{ type: 'plan_update', sessionId: S, steps: [] }])
    expect(n('turn/plan/updated', {})).toEqual([])
  })

  // Output while a command is running (measured for #58): {threadId, turnId, itemId, delta}
  it('commandExecution outputDelta → tool_output_delta', () => {
    const { params, out } = real('long-command', 'item/commandExecution/outputDelta')
    expect(out).toEqual([{ type: 'tool_output_delta', sessionId: S, callId: dig(params, 'itemId'), text: 'long-done\n' }])
  })

  // Hand-written: no run sends an empty chunk
  it('an empty output chunk says nothing', () => {
    expect(n('item/commandExecution/outputDelta', { itemId: 'exec-1', delta: '' })).toEqual([])
  })

  it('the start of a commandExecution → tool_call (the full command text is the title)', () => {
    const { params, out } = real('approval', 'item/started', (p) => dig(p, 'item.type') === 'commandExecution')
    expect(out).toMatchObject([
      {
        type: 'tool_call',
        sessionId: S,
        callId: dig(params, 'item.id'),
        summary: { tool: 'Bash', title: "/bin/zsh -lc 'touch probe-1.txt'", paths: [] },
        input: { command: "/bin/zsh -lc 'touch probe-1.txt'", cwd: dig(params, 'item.cwd') },
      },
    ])
  })

  // Nothing reads it and every card folds; this guess called every `git` command read-only, `git push` too (#428)
  it('a command carries no read-only guess', () => {
    const out = n('item/started', { item: { type: 'commandExecution', id: 'e', command: "/bin/zsh -lc 'git push'" } })
    expect((out[0] as { summary: object }).summary).not.toHaveProperty('readOnly')
  })

  it('fileChange completed → tool_result + files_touched (for conflict detection)', () => {
    const { params, out } = real('files', 'item/completed', (p) => dig(p, 'item.type') === 'fileChange')
    expect(out.map((e) => e.type)).toEqual(['tool_result', 'files_touched'])
    expect(out[1]).toMatchObject({ paths: ['<cwd>/gone.txt'] })
    expect(dig(params, 'item.changes.0.path')).toBe('<cwd>/gone.txt')
  })

  it('a declined file change marks no file, a failed one still does (it may have written some); a move marks both paths (#843)', () => {
    const change = (status: string) => n('item/completed', { item: { type: 'fileChange', id: 'fc', status, changes: [{ path: 'src/a.ts', diff: '+1' }] } })
    expect(change('declined').map((e) => e.type)).toEqual(['tool_result'])
    expect(change('failed')).toMatchObject([{ type: 'tool_result', ok: false }, { type: 'files_touched', paths: ['src/a.ts'] }])
    const moved = n('item/completed', {
      item: { type: 'fileChange', id: 'fc', status: 'completed', changes: [{ path: 'src/a.ts', diff: '', kind: { type: 'update', move_path: 'src/b.ts' } }] },
    })
    expect(moved[1]).toMatchObject({ type: 'files_touched', paths: ['src/a.ts', 'src/b.ts'] })
  })

  it('a failed command gets ok=false and its own words as the result', () => {
    const { out } = real('command-failed', 'item/completed', (p) => dig(p, 'item.type') === 'commandExecution')
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: false, summary: 'ls: /no-such-folder-xyz: No such file or directory\n' })
  })

  it('a declined command closes as not ok and says so (#843)', () => {
    const { out } = real('approval', 'item/completed', (p) => dig(p, 'item.status') === 'declined')
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: false, summary: '(declined)' })
    expect(out[0]).not.toHaveProperty('output')
  })

  // Hand-written: a declined edit, an interrupted agent call and a failed dynamic call are not produced by a cheap real run
  it('a declined edit, an interrupted agent call and a failed dynamic call close as not ok and say so (#843)', () => {
    const edit = n('item/completed', { item: { type: 'fileChange', id: 'f', status: 'declined', changes: [{ path: 'src/a.ts', diff: '+1', kind: { type: 'update' } }] } })
    expect(edit[0]).toMatchObject({ type: 'tool_result', ok: false, summary: '(declined)' })
    const agent = n('item/completed', { item: { type: 'collabAgentToolCall', id: 'c', tool: 'wait', status: 'interrupted' } })
    expect(agent[0]).toMatchObject({ type: 'tool_result', ok: false, summary: '(interrupted)' })
    const dynamic = n('item/completed', { item: { type: 'dynamicToolCall', id: 'd', tool: 't', status: 'completed', success: false } })
    expect(dynamic[0]).toMatchObject({ type: 'tool_result', ok: false })
  })

  /*
   * An MCP call's answer is carried in a **different place** from commandExecution (result and
   * error). Because that place was not read, a failed MCP card was red with not a single
   * character of reason (dogfooding 2026-09-08: the same tool was succeeding in a neighboring
   * session).
   */
  /*
   * There was a case where a single differing argument name kept one session failing on its own
   * (dogfooding 2026-09-08: the call that worked used {message}, the one that failed used
   * {query}). With only the tool name on the card, the two look identical on screen.
   */
  it('an MCP call card shows arguments too — the argument is what distinguishes two calls of the same tool', () => {
    const out = n('item/started', {
      item: {
        type: 'mcpToolCall', id: 'm0', server: 'docs-mcp', tool: 'api_retriever',
        status: 'inProgress', arguments: { query: 'Struct' },
      },
    })
    expect(out[0]).toMatchObject({ type: 'tool_call' })
    expect((out[0] as { summary: { title: string } }).summary.title).toBe(
      'docs-mcp: api_retriever {query: Struct}',
    )
  })

  /*
   * The commands tier (#512): the screen re-reads the proposal lists and fills a worktree window by the call's
   * name and title, so a command run through centralu_run must arrive as the command.
   */
  it('a centralu_run card is the command it runs, with its arguments', () => {
    const summary = (args: unknown) =>
      (n('item/started', { item: { type: 'mcpToolCall', id: 'r0', server: 'centralu', tool: 'centralu_run', status: 'inProgress', arguments: args } })[0] as {
        summary: { tool: string; title: string }
      }).summary
    expect(summary({ command: 'propose_skill', args: { name: 'weekly-report', content: 'x' } }).tool).toBe('propose_skill')
    expect(summary(JSON.stringify({ command: 'ask_project', args: { project: 'Docs' } }))).toMatchObject({
      tool: 'ask_project',
      title: 'Docs',
    })
    // Called from inside exec, the item carries no arguments: it stays the call, which the screen answers by re-reading both lists
    expect(summary({}).tool).toBe('centralu_run')
    expect(summary({ command: 'mcp__x__y' }).tool).toBe('centralu_run')
  })

  it('a long argument is trimmed — seeing the shape is enough, the full body is not needed', () => {
    const out = n('item/started', {
      item: {
        type: 'mcpToolCall', id: 'm4', server: 's', tool: 't', status: 'inProgress',
        arguments: { message: 'x'.repeat(200) },
      },
    })
    const title = (out[0] as { summary: { title: string } }).summary.title
    expect(title.length).toBeLessThan(120)
    expect(title).toContain('message: xxx')
    expect(title.endsWith('…}')).toBe(true)
  })

  it("an MCP tool's image is drawn after its card, not dropped (#843)", () => {
    const out = n('item/completed', {
      item: {
        type: 'mcpToolCall', id: 'm5', server: 'browser', tool: 'screenshot', status: 'completed',
        result: { content: [{ type: 'text', text: 'Took a screenshot' }, { type: 'image', data: 'aWJs', mimeType: 'image/jpeg' }], structuredContent: null },
      },
    })
    expect(out).toMatchObject([
      { type: 'tool_result', ok: true, summary: 'Took a screenshot' },
      { type: 'message_image', sessionId: S, mime: 'image/jpeg', data: 'aWJs' },
    ])
  })

  it('an MCP failure carries a reason — an empty card says nothing', () => {
    const out = n('item/completed', {
      item: {
        type: 'mcpToolCall', id: 'm1', server: 'docs-mcp', tool: 'document_retriever',
        status: 'failed', error: { message: 'unexpected error' }, result: null,
      },
    })
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: false, summary: 'unexpected error' })
  })

  it('an MCP success carries the answer body', () => {
    const { out } = real('mcp-call', 'item/completed', (p) => dig(p, 'item.type') === 'mcpToolCall')
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: true, summary: 'pong' })
  })

  // Hand-written: an answer of several parts, which the probe server's one-word answer is not
  it('an MCP answer of several parts joins them', () => {
    const out = n('item/completed', {
      item: {
        type: 'mcpToolCall', id: 'm2', server: 'docs-mcp', tool: 'api_retriever',
        status: 'completed', error: null,
        result: { content: [{ type: 'text', text: 'first line' }, { type: 'text', text: 'second line' }] },
      },
    })
    expect(out[0]).toMatchObject({ ok: true, summary: 'first line\nsecond line' })
  })

  it('when only a structured answer exists, that is carried instead', () => {
    const out = n('item/completed', {
      item: {
        type: 'mcpToolCall', id: 'm3', server: 's', tool: 't', status: 'completed',
        error: null, result: { content: [], structuredContent: { ok: 1 } },
      },
    })
    expect(out[0]).toMatchObject({ summary: '{"ok":1}' })
  })

  it('drops user-message and reasoning items (conversation-window noise)', () => {
    expect(n('item/started', { item: { type: 'userMessage', id: 'u' } })).toEqual([])
    expect(n('item/completed', { item: { type: 'reasoning', id: 'r' } })).toEqual([])
  })

  /*
   * Viewing an image (#40). Measured shape: {type:'imageView', id, path} — only the path arrives.
   * data must stay empty here (a pure function) since the adapter reads the file to fill it in.
   */
  it('imageView completed → message_image carrying only the path (no tool line is created)', () => {
    expect(n('item/started', { item: { type: 'imageView', id: 'iv', path: '/tmp/shot.png' } })).toEqual([])
    expect(n('item/completed', { item: { type: 'imageView', id: 'iv', path: '/tmp/shot.png' } })).toEqual([
      { type: 'message_image', sessionId: S, mime: '', data: '', path: '/tmp/shot.png' },
    ])
  })

  it('drops an imageView with no path (nothing to draw)', () => {
    expect(n('item/completed', { item: { type: 'imageView', id: 'iv' } })).toEqual([])
  })
})

/*
 * A tool call is kept whole (#221). The card's summary stays as it was — the first 2,000 characters of a result, the
 * paths of a file change — and the record goes in `output` and `input`. Shapes follow generated/v2/ThreadItem.ts.
 */
describe('the whole record of a tool call (#221)', () => {
  it('a result keeps its whole output, and the card still shows the first 2,000 characters', () => {
    const { params, out } = real('long-output', 'item/completed', (p) => dig(p, 'item.type') === 'commandExecution')
    const log = dig(params, 'item.aggregatedOutput') as string
    expect(log.length).toBeGreaterThan(2000)
    expect(out[0]).toMatchObject({ type: 'tool_result', ok: true, summary: log.slice(0, 2000), output: log })
  })

  it('an MCP result keeps its whole text, and an empty result carries no output', () => {
    const text = 'x'.repeat(5000)
    const [mcp] = n('item/completed', {
      item: { type: 'mcpToolCall', id: 'm', server: 's', tool: 't', status: 'completed', result: { content: [{ type: 'text', text }] } },
    })
    expect(mcp).toMatchObject({ output: text })
    const [empty] = n('item/completed', { item: { type: 'fileChange', id: 'fc', status: 'completed', changes: [] } })
    expect(empty).not.toHaveProperty('output')
  })

  it('a file change keeps each file with its diff, where the card has only the paths', () => {
    const changes = [
      { path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-old\n+new' },
      { path: 'src/b.ts', kind: { type: 'add' }, diff: '+export {}' },
    ]
    const [call] = n('item/started', { item: { type: 'fileChange', id: 'fc', status: 'inProgress', changes } })
    expect(call).toMatchObject({ type: 'tool_call', summary: { tool: 'Edit', title: 'src/a.ts, src/b.ts' }, input: { changes } })
  })

  it('a moved file is named so on its card, not as an Edit (#2060; a create and a delete: replay.test.ts `files`)', () => {
    const moved = n('item/started', {
      item: { type: 'fileChange', id: 'fc', status: 'inProgress', changes: [{ path: 'src/a.ts', diff: '', kind: { type: 'update', move_path: 'src/b.ts' } }] },
    })
    expect(moved[0]).toMatchObject({ summary: { tool: 'Move' } })
    // Nothing said of the files, or a kind this build does not know: an Edit
    const [none] = n('item/started', { item: { type: 'fileChange', id: 'fc', status: 'inProgress', changes: [] } })
    const [unknown] = n('item/started', { item: { type: 'fileChange', id: 'fc', status: 'inProgress', changes: [{ path: 'a', diff: '', kind: { type: 'rename' } }] } })
    expect([none, unknown]).toMatchObject([{ summary: { tool: 'Edit', title: 'Edit files' } }, { summary: { tool: 'Edit' } }])
  })

  it('a command keeps what was asked and none of how it went; an MCP call keeps its arguments', () => {
    const [cmd] = n('item/started', {
      item: {
        type: 'commandExecution', id: 'e', command: 'ls', cwd: '/repo', status: 'inProgress',
        aggregatedOutput: null, exitCode: null, durationMs: null, processId: 'pty-1',
      },
    })
    expect((cmd as { input?: unknown }).input).toEqual({ command: 'ls', cwd: '/repo' })
    const args = { query: 'boundaries', limit: 5 }
    const [mcp] = n('item/started', {
      item: { type: 'mcpToolCall', id: 'm', server: 's', tool: 't', status: 'inProgress', arguments: args, result: null, error: null },
    })
    expect((mcp as { input?: unknown }).input).toEqual({ server: 's', tool: 't', arguments: args })
  })
})

describe('state and gauges', () => {
  it('turn/completed → turn_complete', () => {
    expect(real('basic', 'turn/completed').out).toEqual([{ type: 'turn_complete', sessionId: S }])
  })

  /*
   * The turn of a model the provider does not have, as the app-server sent it: a `failed` turn whose `codexErrorInfo` is the
   * catch-all `other` (not `badRequest`: the hand-written cases below assumed it was), the provider's 400 as the message
   * body. It is a refused model by the body alone.
   */
  it('a turn that failed because the model does not exist is a refused model, by the provider’s 400', () => {
    const { out } = real('failed', 'turn/completed')
    expect(out).toMatchObject([{ type: 'error', error: { retryable: false, data: { reason: 'model_rejected', model: 'no-such-model-xyz' } } }])
    expect(out.map((e) => e.type)).not.toContain('turn_complete')
  })

  it('the error notification of that turn leaves no marker of its own: the turn’s end says it once (#168)', () => {
    expect(real('failed', 'error').out).toEqual([])
  })

  /*
   * A failed turn arrives on the same notification (generated/v2/Turn.ts: status + error). While
   * we were dropping turn.* wholesale here, a turn that died with a 400 still went out as nothing
   * more than turn_complete, same as a successful one — the screen was left with an empty answer,
   * and the state stayed at "waiting for the person". The fixture is the shape of the real incident (#107).
   */
  it("a failed turn/completed whose Codex kind is badRequest is a refused model even when the body is not in the message (#1369)", () => {
    const failed = (codexErrorInfo: unknown) =>
      n('turn/completed', {
        threadId: 't1',
        turn: {
          id: 'turn-7',
          items: [],
          status: 'failed',
          error: { message: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.", codexErrorInfo, additionalDetails: null, misalignment: null },
        },
      })
    expect(failed('badRequest')).toMatchObject([{ type: 'error', error: { retryable: false, data: { reason: 'model_rejected', model: 'gpt-5.5' } } }])
    // Another kind is never a refusal; the catch-all says nothing, so the sentence alone cannot make it one without the provider's 400
    expect(failed('usageLimitExceeded')).toMatchObject([{ type: 'error', error: { retryable: true } }])
    expect(failed(null)).toMatchObject([{ type: 'error', error: { retryable: true } }])
  })

  /**
   * The turn of the issue (#1693), as the app-server sends it: the rollout's `task_complete` error with
   * `codex_error_info: "server_overloaded"`. The marker comes from Codex's kind only, so the host retries this error and not
   * one whose sentence happens to say "capacity" (a usage limit's does too, in other words).
   */
  it('a turn Codex ends with serverOverloaded carries the marker the host retries by (#1693)', () => {
    const failed = (codexErrorInfo: unknown, message = 'Selected model is at capacity. Please try a different model.') =>
      n('turn/completed', { threadId: 't1', turn: { id: 'turn-7', items: [], status: 'failed', error: { message, codexErrorInfo, additionalDetails: null, misalignment: null } } })
    expect(failed('serverOverloaded')).toMatchObject([{ type: 'error', error: { message: 'Selected model is at capacity. Please try a different model.', retryable: true, data: { reason: 'server_overloaded' } } }])
    expect(failed({ responseTooManyFailedAttempts: { httpStatusCode: 429 } })).toMatchObject([{ type: 'error', error: { retryable: true, data: { reason: 'rate_limited' } } }])
    const others = ['usageLimitExceeded', 'rateLimitExceeded', 'internalServerError', null, { responseStreamDisconnected: { httpStatusCode: null } }, { responseTooManyFailedAttempts: { httpStatusCode: 500 } }]
    for (const other of others) {
      expect(failed(other, 'Selected model is at capacity.')).toMatchObject([{ type: 'error', error: { retryable: true } }])
      expect((failed(other, 'Selected model is at capacity.')[0] as { error: { data?: unknown } }).error.data).toBeUndefined()
    }
  })

  it('a failed turn/completed → error (does not emit turn_complete)', () => {
    const out = n('turn/completed', {
      threadId: 't1',
      turn: {
        id: 'turn-7',
        items: [],
        status: 'failed',
        error: {
          message: "The 'opus[1m]' model is not supported",
          codexErrorInfo: 'badRequest',
          additionalDetails: 'invalid_request_error',
          misalignment: null,
        },
      },
    })
    expect(out).toEqual([
      {
        type: 'error',
        sessionId: S,
        error: {
          code: 'internal',
          // A model the provider refuses is its own failure (#1369): retrying cannot help, picking another can
          message: "Codex refused the model opus[1m]: The 'opus[1m]' model is not supported",
          retryable: false,
          data: { reason: 'model_rejected', model: 'opus[1m]' },
        },
      },
    ])
  })

  /*
   * A failed turn arrives as both an `error` notification and a turn/completed(failed) (#168).
   * Measured (from a copy of the database): a single token-refresh failure left the same sentence
   * three times across two lines within the same second. We keep only one line, based on the
   * turn's own outcome. An error that will be retried is not a marker.
   */
  it('a failed turn leaves one marker line — an error notification tied to a turn is left to turn/completed(failed) (#168)', () => {
    const error = { message: 'Your access token could not be refreshed', codexErrorInfo: null, additionalDetails: null, misalignment: null }
    const failed = [
      ...n('error', { error, willRetry: false, threadId: 'th', turnId: 'turn-9' }),
      ...n('turn/completed', { threadId: 'th', turn: { id: 'turn-9', items: [], status: 'failed', error } }),
    ]
    expect(failed.filter((e) => e.type === 'error')).toHaveLength(1)
    // An error outside any turn has no outcome to defer to — it is emitted as-is
    expect(n('error', { error, willRetry: false, threadId: 'th', turnId: '' })).toHaveLength(1)
  })

  it('an error Codex will retry (willRetry) is not a failure marker but the retrying activity (#168)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // As codex-cli 0.153.4 sent it (2026-10-03): the attempt in `message`, the reason in `additionalDetails`
    const error = {
      message: 'Reconnecting... 1/2',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
      additionalDetails: 'stream disconnected before completion: stream closed before response.completed',
      misalignment: null,
    }
    expect(n('error', { error, willRetry: true, threadId: 'th', turnId: 'turn-1' })).toEqual([
      { type: 'activity', sessionId: S, activity: 'retrying' },
    ])
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('stream closed before response.completed'))
    spy.mockRestore()
  })

  it('an interrupted turn is not a failure, and not a finished turn either: it ends as a stop does (#698)', () => {
    expect(real('interrupt', 'turn/completed').out).toEqual([{ type: 'state_change', sessionId: S, state: 'waiting_input', reason: 'interrupted' }])
  })

  it('tokenUsage → usage_update (+ context_update when a window exists)', () => {
    // A reading where the thread's running spend differs from the last request's, so reading the wrong one shows
    const { params, out } = real('basic', 'thread/tokenUsage/updated', (p) => dig(p, 'tokenUsage.total.totalTokens') !== dig(p, 'tokenUsage.last.totalTokens'))
    // `last` is what fills the window; `total` is the thread's running spend and feeds usage_update only
    const total = dig(params, 'tokenUsage.total') as { inputTokens: number; cachedInputTokens: number; outputTokens: number }
    // Codex counts the cached tokens inside its input tokens; the protocol keeps them apart (TokenUsage)
    expect(out[0]).toMatchObject({ type: 'usage_update', tokens: { inputTokens: total.inputTokens - total.cachedInputTokens, outputTokens: total.outputTokens, cacheReadTokens: total.cachedInputTokens } })
    expect(out[1]).toMatchObject({ type: 'context_update', used: dig(params, 'tokenUsage.last.totalTokens'), window: dig(params, 'tokenUsage.modelContextWindow'), exactness: 'exact' })
  })

  // Hand-written: the app-server of 0.160.0 names the window `modelContextWindow` inside `tokenUsage`; an older one put it beside it
  it('an older Codex’s window beside the usage is read too, and a turn/completed with no turn is still a finished turn', () => {
    const usage = { total: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 80, totalTokens: 120 }, last: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 80, totalTokens: 120 } }
    expect(n('thread/tokenUsage/updated', { tokenUsage: usage, contextWindow: 1_000_000 })[1]).toMatchObject({ type: 'context_update', used: 120, window: 1_000_000, exactness: 'exact' })
    expect(n('turn/completed', {})).toEqual([{ type: 'turn_complete', sessionId: S }])
  })

  // #850 item 20: the running reading and the request's own reading split input two ways, and only the request clamped
  it('never counts more cached input than input, in the running reading as in the request', () => {
    const odd = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 150, totalTokens: 120 }
    const params = { tokenUsage: { total: odd, last: odd } }
    expect(n('thread/tokenUsage/updated', params)[0]).toMatchObject({ type: 'usage_update', tokens: { inputTokens: 0, cacheReadTokens: 100 } })
    expect(new CodexRequestInputs().take(params)).toEqual({ inputTokens: 0, cacheReadTokens: 100, outputTokens: 20 })
  })

  /*
   * A usage update is not the same as hitting a limit.
   *
   * Without this distinction, a codex session flipped to 'limited' right after its very first
   * tool call — even when the measured value was 27%. The spinning icon froze, dimmed, and a
   * nonexistent label got slapped on. The tool tells us directly through
   * `rateLimitReachedType`, and we simply were not looking at it.
   */
  it('nothing happens while the limit has not been hit yet — usage climbing is normal', () => {
    expect(
      n('account/rateLimits/updated', {
        rateLimits: {
          primary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: 1787198872 },
          rateLimitReachedType: null,
        },
      }),
    ).toEqual([])
  })

  it('limit_reached only once it is actually hit (includes the weekly window and reset time)', () => {
    const out = n('account/rateLimits/updated', {
      rateLimits: {
        primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1787198872 },
        rateLimitReachedType: 'rate_limit_reached',
      },
    })
    expect(out[0]).toMatchObject({ type: 'limit_reached', usedPercent: 100, windowMins: 10080 })
    expect((out[0] as { resumeAt?: string }).resumeAt).toMatch(/^\d{4}-/)
  })

  it('reads the weekly window when it is the one that is full, not the 5 hour one', () => {
    const out = n('account/rateLimits/updated', {
      rateLimits: {
        primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1787100000 },
        secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1787198872 },
        rateLimitReachedType: 'rate_limit_reached',
      },
    })
    expect(out[0]).toMatchObject({ usedPercent: 100, windowMins: 10080, resumeAt: new Date(1787198872 * 1000).toISOString() })
  })

  it('resumes at the later reset when both windows are full', () => {
    const out = n('account/rateLimits/updated', {
      rateLimits: {
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1787100000 },
        secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1787198872 },
        rateLimitReachedType: 'rate_limit_reached',
      },
    })
    expect(out[0]).toMatchObject({ windowMins: 10080, resumeAt: new Date(1787198872 * 1000).toISOString() })
  })

  it('a spend limit is a limit too', () => {
    const out = n('account/rateLimits/updated', {
      rateLimits: { primary: { usedPercent: 40 }, spendControlReached: true },
    })
    expect(out[0]).toMatchObject({ type: 'limit_reached', credits: true })
  })

  it('a credits limit is marked so Centralu never continues it by itself (#1415); a five-hour or weekly one is not', () => {
    const credits = n('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 40 }, rateLimitReachedType: 'credits_depleted' } })
    expect(credits[0]).toMatchObject({ type: 'limit_reached', credits: true })
    const window = n('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1787100000 }, rateLimitReachedType: 'rate_limit_reached' } })
    expect(window[0]).not.toHaveProperty('credits')
  })

  it('thread/name/updated → session_title (FR-18 automatic naming), from the `threadName` Codex sends (#1339)', () => {
    // generated/v2/ThreadNameUpdatedNotification.ts: { threadId, threadName? }
    expect(n('thread/name/updated', { threadId: 't1', threadName: 'auth refactor' })).toEqual([
      // auto:true — a name the tool made up on its own, so it never overwrites a name the person set (issue #5)
      { type: 'session_title', sessionId: S, title: 'auth refactor', auto: true },
    ])
    // A CLI that names it `name` still names the session
    expect(n('thread/name/updated', { name: 'auth refactor' })).toEqual([{ type: 'session_title', sessionId: S, title: 'auth refactor', auto: true }])
  })

  it('thread/name/updated without a name says nothing, rather than blank an automatically named session', () => {
    expect(n('thread/name/updated', { threadId: 't1' })).toEqual([])
    expect(n('thread/name/updated', { threadId: 't1', threadName: '' })).toEqual([])
  })

  /*
   * Codex streams compaction as a ThreadItem (generated/v2/ThreadItem.ts: `contextCompaction`).
   * Without filtering it out, it flows through itemSummary and creates a **fake tool-call line**
   * in the conversation. Measured on codex-cli 0.147.0, 0.153.4 and 0.160.0 (#303).
   */
  it('a compaction item is an activity, not a tool call', () => {
    expect(real('compact', 'item/started', (p) => dig(p, 'item.type') === 'contextCompaction').out).toEqual([{ type: 'activity', sessionId: S, activity: 'compacting' }])
  })

  /*
   * #303: the completed item is the only sign of a finished compaction Codex sends (no `thread/compacted` on 0.147.0,
   * 0.153.4 or 0.160.0), so a marker read only from that notification would never appear for Codex.
   */
  it('a completed compaction item clears the activity and leaves the compaction marker', () => {
    expect(real('compact', 'item/completed', (p) => dig(p, 'item.type') === 'contextCompaction').out).toEqual([
      { type: 'activity', sessionId: S, activity: null },
      { type: 'compaction', sessionId: S, failed: false },
    ])
  })

  /*
   * A review (/review -> the review/start RPC) is the same kind of thing — the measured shape
   * (from the real app-server): enteredReviewMode -> agentMessage (the full result streaming) ->
   * exitedReviewMode (with the full text on review). Without filtering the start/end items, they
   * become unidentifiable tool lines, and emitting exited's review again would append the result
   * that already arrived via agentMessage a second time.
   */
  it('the start-of-review item is activity=reviewing', () => {
    expect(n('item/started', { item: { type: 'enteredReviewMode', id: 'i1', review: 'current changes' } })).toEqual([
      { type: 'activity', sessionId: S, activity: 'reviewing' },
    ])
  })

  it('the end-of-review item only clears the activity, without emitting the result again (it already arrived via agentMessage)', () => {
    expect(n('item/completed', { item: { type: 'exitedReviewMode', id: 'i2', review: '- [P1] …' } })).toEqual([
      { type: 'activity', sessionId: S, activity: null },
    ])
    // Neither side (started/completed) becomes a tool line
    expect(n('item/completed', { item: { type: 'enteredReviewMode', id: 'i1' } })).toEqual([])
    expect(n('item/started', { item: { type: 'exitedReviewMode', id: 'i2' } })).toEqual([
      { type: 'activity', sessionId: S, activity: null },
    ])
  })

  /*
   * The name lives at the top level, but reading invocation.tool made every one of Codex's MCP
   * calls collapse into 'MCP' — there was no way to tell which tool was used from the
   * conversation window.
   */
  it('an MCP tool call shows the server and tool name', () => {
    const { out } = real('mcp-call', 'item/started', (p) => dig(p, 'item.type') === 'mcpToolCall')
    expect(out[0]).toMatchObject({ type: 'tool_call', summary: { tool: 'ping', title: 'probe: ping' } })
  })

  it('Centralu’s own tools are drawn by what they did, with the mark the card draws them by (#730)', () => {
    const { out } = real('centralu-read', 'item/started', (p) => dig(p, 'item.server') === 'centralu' && dig(p, 'item.tool') === 'read_session')
    expect(out[0]).toMatchObject({ summary: { tool: 'read_session', title: 'Listed sessions', centralu: { tool: 'read_session', label: 'Listed sessions' } } })
    const sent = real('centralu-mail', 'item/started', (p) => dig(p, 'item.tool') === 'mail' && dig(p, 'item.arguments.action') === 'send')
    expect(sent.out[0]).toMatchObject({ summary: { tool: 'mail', centralu: { tool: 'mail' } } })
  })

  // Hand-written: a call named list_sessions, which no recording holds (in them the model lists through read_session)
  it('a call of the old list_sessions is drawn the same way', () => {
    expect(n('item/started', { item: { type: 'mcpToolCall', id: 'm2', server: 'centralu', tool: 'list_sessions', status: 'inProgress' } })[0]).toMatchObject({
      summary: { tool: 'list_sessions', title: 'Listed sessions', centralu: { tool: 'list_sessions', label: 'Listed sessions' } },
    })
  })

  it('thread/compacted → the compaction marker (FR-14), for a CLI that still sends it', () => {
    expect(n('thread/compacted', {})).toEqual([{ type: 'compaction', sessionId: S, failed: false }])
  })

  it('thread/goal/updated → a goal event (2026-09-07 — codex vocabulary carried through unchanged)', () => {
    const out = n('thread/goal/updated', {
      threadId: 't1',
      turnId: null,
      goal: { threadId: 't1', objective: 'build green', status: 'blocked', tokenBudget: 50000, tokensUsed: 1200, createdAt: 1, updatedAt: 2 },
    })
    expect(out).toEqual([
      { type: 'goal', sessionId: S, goal: { objective: 'build green', status: 'blocked', tokenBudget: 50000, tokensUsed: 1200 } },
    ])
  })

  it('thread/goal/cleared → goal:null (a clearing notification)', () => {
    expect(real('resume', 'thread/goal/cleared').out).toEqual([{ type: 'goal', sessionId: S, goal: null }])
  })

  it('an updated with status:complete is a clearing too — an achieved badge must not stay forever (dogfooding 2026-09-07)', () => {
    const out = n('thread/goal/updated', {
      threadId: 't1',
      turnId: null,
      goal: { threadId: 't1', objective: 'build green', status: 'complete', tokenBudget: null, tokensUsed: 900, createdAt: 1, updatedAt: 2 },
    })
    expect(out).toEqual([{ type: 'goal', sessionId: S, goal: null }])
  })

  it('drops an unknown notification silently (does not break as the protocol grows)', () => {
    expect(n('thread/realtime/audioDelta', { blob: 'x' })).toEqual([])
    expect(n('totally/new/method', {})).toEqual([])
  })
})

/*
 * #303: a compaction can have two signs, the completed item and the deprecated `thread/compacted`. Every measured CLI
 * sent only the item, but one that sends both must still leave one marker, in either order.
 */
describe('one compaction marker per compaction (CompactionMarks)', () => {
  const item = (turnId: string) => ({ method: 'item/completed', params: { turnId, item: { type: 'contextCompaction', id: 'c' } } })
  const notice = (turnId: string) => ({ method: 'thread/compacted', params: { threadId: 't', turnId } })

  it('admits the item alone (0.160.0) and the notice alone (a CLI that only sends that)', () => {
    const marks = new CompactionMarks()
    expect([marks.admit(item('u1')), marks.admit(notice('u2'))]).toEqual([true, true])
  })

  it('pairs the item and the notice of one turn, in either order', () => {
    const marks = new CompactionMarks()
    expect([marks.admit(item('u1')), marks.admit(notice('u1'))]).toEqual([true, false])
    expect([marks.admit(notice('u2')), marks.admit(item('u2'))]).toEqual([true, false])
  })

  it('keeps two compactions of one turn that each send only the item, and pairs per turn', () => {
    const marks = new CompactionMarks()
    expect([marks.admit(item('u1')), marks.admit(item('u1')), marks.admit(notice('u1')), marks.admit(notice('u1'))]).toEqual([
      true, true, false, false,
    ])
    // A notice for a turn whose item already found its partner is a compaction of its own
    expect(marks.admit(notice('u1'))).toBe(true)
  })
})

describe('approval request conversion (the basis for approving right from the banner)', () => {
  it('a command approval → kind=command (a shape the banner can approve directly)', () => {
    const asked = recordedServerRequests('approval').find((r) => r.method === 'item/commandExecution/requestApproval')!
    // The real request carries the command and folder itself, not an `item`
    expect(approvalDetailFrom(asked.method, asked.params as Record<string, unknown>)).toEqual({ kind: 'command', command: "/bin/zsh -lc 'touch probe-1.txt'", cwd: '<cwd>' })
  })

  // Hand-written: the older shape, which names an item (what the first version of this test assumed the app-server sends)
  it('a command approval that names its item in `item` is read the same', () => {
    const d = approvalDetailFrom('item/commandExecution/requestApproval', {
      item: { command: 'npm run build', cwd: '/tmp/p' },
    })
    expect(d).toEqual({ kind: 'command', command: 'npm run build', cwd: '/tmp/p' })
  })

  it('a file-edit approval → kind=file_edit with the changes of the item it names (branches to "needs review" since the diff must be seen)', () => {
    const d = approvalDetailFrom(
      'item/fileChange/requestApproval',
      { threadId: 't', turnId: 'u', itemId: 'fc', startedAtMs: 1, reason: null, grantRoot: null },
      [
        { path: 'a.ts', diff: '+x' },
        { path: 'b.ts', diff: '-y' },
      ],
    )
    expect(d).toEqual({ kind: 'file_edit', path: 'a.ts', diffPreview: 'a.ts\n+x\n\nb.ts\n-y', multi: true })
  })

  it('a file-edit approval whose item is unknown says (no path) rather than an empty path (#169)', () => {
    const d = approvalDetailFrom('item/fileChange/requestApproval', { threadId: 't', turnId: 'u', itemId: 'gone', startedAtMs: 1 })
    expect(d).toEqual({ kind: 'file_edit', path: '(no path)', diffPreview: '', multi: false })
  })

  it('the older applyPatchApproval builds its card from fileChanges, keyed by path (#169)', () => {
    const d = approvalDetailFrom('applyPatchApproval', {
      conversationId: 't',
      callId: 'c',
      fileChanges: {
        'src/a.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: null },
        'src/new.ts': { type: 'add', content: 'export {}\n' },
      },
      reason: null,
      grantRoot: null,
    })
    expect(d).toEqual({
      kind: 'file_edit',
      path: 'src/a.ts',
      diffPreview: 'src/a.ts\n@@ -1 +1 @@\n-a\n+b\n\n\nsrc/new.ts\nexport {}\n',
      multi: true,
    })
  })

  it('reads a list where an object was meant as empty, not as files named 0, 1, … (#850)', () => {
    // `obj` took a list for an object here, where the links' `isObj` did not: its indices became the card's paths
    const d = approvalDetailFrom('applyPatchApproval', { fileChanges: [{ type: 'update', unified_diff: '-a\n+b\n' }] })
    expect(d).toEqual({ kind: 'file_edit', path: '(no path)', diffPreview: '', multi: false })
  })

  // #683: without these fields a network approval draws `Run ` and nothing, and a delete reads as an edit
  it('keeps what a command approval says beyond its command: the network host, stdin, the reason', () => {
    expect(
      approvalDetailFrom('item/commandExecution/requestApproval', {
        kind: 'command',
        threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1, environmentId: null,
        reason: 'needs network access to fetch the docs',
        networkApprovalContext: { host: 'docs.example.com', protocol: 'https' },
        command: null,
        cwd: '/tmp/p',
      }),
    ).toEqual({
      kind: 'command',
      command: '',
      cwd: '/tmp/p',
      reason: 'needs network access to fetch the docs',
      network: { host: 'docs.example.com', protocol: 'https' },
    })
    expect(
      approvalDetailFrom('item/commandExecution/requestApproval', { kind: 'writeStdin', command: 'y', cwd: '/tmp/p' }),
    ).toEqual({ kind: 'command', command: 'y', cwd: '/tmp/p', stdin: true })
  })

  it("keeps a single file change's kind: a delete, a move, a new file", () => {
    const one = (kind: Record<string, unknown>) =>
      approvalDetailFrom('item/fileChange/requestApproval', { itemId: 'fc' }, fileChangesOf({ changes: [{ path: 'a.ts', kind, diff: '-a' }] }))
    expect(one({ type: 'delete' })).toMatchObject({ path: 'a.ts', change: 'delete' })
    expect(one({ type: 'update', move_path: 'b.ts' })).toMatchObject({ change: 'move', movePath: 'b.ts' })
    expect(one({ type: 'update', move_path: null })).toMatchObject({ change: 'update' })
    expect(one({ type: 'add' })).toMatchObject({ change: 'add' })
    // The older request carries the same kinds
    expect(approvalDetailFrom('applyPatchApproval', { fileChanges: { 'old.ts': { type: 'delete', content: 'x' } } })).toMatchObject({ path: 'old.ts', change: 'delete' })
  })

  it('an unknown approval kind becomes other (leaves the judgment to the person)', () => {
    expect(approvalDetailFrom('item/unknown/requestApproval', { x: 1 })).toMatchObject({ kind: 'other' })
  })
})

describe('approval decision mapping (the ones we use, out of the six confirmed in M0)', () => {
  it('allow, deny, always allow', () => {
    expect(toCodexDecision('allow')).toBe('accept')
    expect(toCodexDecision('deny')).toBe('decline')
    // The protocol has a value that maps exactly to "always allow, this session"
    expect(toCodexDecision('always')).toBe('acceptForSession')
  })

  /*
   * Regression: we read `contextWindow`, Codex sends `modelContextWindow`
   * (generated/v2/ThreadTokenUsage.ts). Nothing failed — `usage_update` still went out, so
   * tokens looked right and only the percentage was missing, while the adapter went on
   * declaring `contextUsage: 'exact'`. The shape below is copied from the generated type.
   */
  describe('the context window comes from modelContextWindow', () => {
    const notification = {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 't1',
        turnId: 'turn1',
        tokenUsage: {
          // total is cumulative across the thread; last is this turn. They differ on purpose here.
          total: { totalTokens: 900000, inputTokens: 800000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 100000, reasoningOutputTokens: 0 },
          last: { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0 },
          modelContextWindow: 200000,
        },
      },
    }

    it('emits context_update so a percentage can be shown', () => {
      const events = n(notification.method, notification.params)
      const ctx = events.find((e) => e.type === 'context_update')
      // 1200 (this turn), not 900000 (everything the thread has spent)
      expect(ctx).toMatchObject({ used: 1200, window: 200000, exactness: 'exact' })
    })

    /*
     * Regression: reading `total` put the thread's running spend against a fixed window, and
     * the gauge reported 149,084% on a real session before anyone noticed.
     */
    it('a value larger than the window is a misread, not a reading, so it is not emitted', () => {
      __resetWarningsForTest()
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const absurd = {
        ...notification,
        params: {
          ...notification.params,
          tokenUsage: { ...notification.params.tokenUsage, last: { ...notification.params.tokenUsage.last, totalTokens: 1_235_017_921 } },
        },
      }
      const events = n(absurd.method, absurd.params)
      expect(events.some((e) => e.type === 'context_update')).toBe(false)
      expect(events.some((e) => e.type === 'usage_update')).toBe(true)
      expect(spy).toHaveBeenCalled()
      spy.mockRestore()
    })

    it('when the window is missing, that fact is not buried silently', () => {
      __resetWarningsForTest()
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const without = { ...notification, params: { ...notification.params, tokenUsage: { ...notification.params.tokenUsage, modelContextWindow: null } } }
      const events = n(without.method, without.params)
      expect(events.some((e) => e.type === 'context_update')).toBe(false)
      expect(events.some((e) => e.type === 'usage_update')).toBe(true)
      expect(spy).toHaveBeenCalled()
      spy.mockRestore()
    })
  })
})

/*
 * Prompt cache accounting (docs/agent-host/prompt-cache.md): the request a token usage notification closes is `last`, once.
 * Codex sends the count again with other updates; a repeat has the same `total`.
 */
describe('CodexRequestInputs', () => {
  const breakdown = (input: number, cached: number) => ({
    totalTokens: input + 10, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0,
  })
  const params = (total: number, last: [number, number]) => ({
    threadId: 't1',
    turnId: 'turn1',
    tokenUsage: { total: breakdown(total, 0), last: breakdown(...last), modelContextWindow: 200_000 },
  })

  it('gives the last request, cached input taken out of the uncached part, its output, and no write figure', () => {
    const r = new CodexRequestInputs()
    expect(r.take(params(5_000, [5_000, 4_000]))).toEqual({ inputTokens: 1_000, cacheReadTokens: 4_000, outputTokens: 10 })
  })

  it('gives nothing for a repeat of the same total, and the next request once the total moves', () => {
    const r = new CodexRequestInputs()
    expect(r.take(params(5_000, [5_000, 4_000]))).toBeDefined()
    expect(r.take(params(5_000, [5_000, 4_000]))).toBeUndefined()
    expect(r.take(params(11_000, [6_000, 5_000]))).toEqual({ inputTokens: 1_000, cacheReadTokens: 5_000, outputTokens: 10 })
  })

  it('gives nothing for a notification without input', () => {
    expect(new CodexRequestInputs().take({ tokenUsage: {} })).toBeUndefined()
  })
})

describe('a spawnAgent card held open while its child runs (#843)', () => {
  const result = { type: 'tool_result' as const, sessionId: S, callId: 'spawn', ok: true, summary: '' }
  const ended = (thread: string) => ({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'c', status: 'completed' } } })

  it('lets the result go when every child it started ended, and not before', () => {
    const tracker = new CodexChildTracker(S)
    expect(tracker.hold(result, ['a', 'b'])).toBe(true)
    expect(tracker.push('a', ended('a')).filter((e) => e.type === 'tool_result')).toEqual([])
    expect(tracker.push('b', ended('b')).filter((e) => e.type === 'tool_result')).toEqual([result])
  })

  it('does not hold for a child that already ended, and closes a held card with the reason when the process goes', () => {
    const tracker = new CodexChildTracker(S)
    tracker.push('a', ended('a'))
    expect(tracker.hold(result, ['a'])).toBe(false)
    expect(tracker.hold(result, ['b'])).toBe(true)
    expect(tracker.release('Ended with the session process').filter((e) => e.type === 'tool_result')).toEqual([
      { type: 'tool_result', sessionId: S, callId: 'spawn', ok: false, summary: 'Ended with the session process' },
    ])
  })

  it('a child whose held card closes with the process leaves no line of its own, as the card says it; a child with no held card does (#2233)', () => {
    const tracker = new CodexChildTracker(S)
    tracker.link('a', 'spawn', 'review the diff')
    tracker.link('b', 'other', 'run the tests')
    tracker.push('a', { method: 'turn/started', params: { turn: { id: 'ta' } } })
    tracker.push('b', { method: 'turn/started', params: { turn: { id: 'tb' } } })
    expect(tracker.hold(result, ['a'])).toBe(true)
    const out = tracker.release('Ended with the session process')
    expect(out.filter((e) => e.type === 'tool_result')).toMatchObject([{ callId: 'spawn', ok: false }])
    expect(out.flatMap((e) => (e.type === 'notice' ? [e.text] : []))).toEqual(['Background agent "run the tests" stopped: Ended with the session process'])
  })
})

describe('what a Codex thread keeps past a turn, when the process ends (#2027)', () => {
  it('a kept command ends stopped with the process; an active goal leaves the list with no ending, as the thread keeps it', () => {
    const tracker = new CodexChildTracker(S)
    // The real frames: the kept command's start and the turn that ended with it running, then the goal set
    const kept = recordedNotifications('background-kept')
    const firstEnd = kept.findIndex((n) => n.method === 'turn/completed')
    for (const n of kept.slice(0, firstEnd + 1)) tracker.own(n)
    for (const n of recordedNotifications('goal-set', 'thread/goal/updated')) tracker.own(n)
    const out = tracker.release('Ended with the session process')
    const lists = out.flatMap((e) => (e.type === 'background_tasks' ? [e] : []))
    expect(lists).toHaveLength(1)
    expect(lists[0]!.live).toEqual([])
    expect(lists[0]!.ended?.map((t) => `${t.kind} ${t.status}`)).toEqual(['shell stopped'])
    expect(out.flatMap((e) => (e.type === 'notice' ? [e.text] : []))).toEqual([`Background shell "/bin/zsh -lc 'sleep 25; echo kept-done'" stopped: Ended with the session process`])
  })

  it('a goal alone leaves the list when the process ends', () => {
    const tracker = new CodexChildTracker(S)
    for (const n of recordedNotifications('goal-set', 'thread/goal/updated')) tracker.own(n)
    expect(tracker.release('Ended with the session process')).toEqual([{ type: 'background_tasks', sessionId: S, live: [] }])
    // Nothing listed, nothing said
    expect(tracker.release('Ended with the session process')).toEqual([])
  })
})

describe('an active goal whose turn was stopped (#2027, #2248 review)', () => {
  // Real frames, in the order they came: the goal set, then from `interrupt` the turn the person stopped and the turn that started after it
  const goal = recordedNotifications('goal-set', 'thread/goal/updated')
  const frames = recordedNotifications('interrupt')
  const stop = frames.findIndex((n) => n.method === 'turn/completed' && asObj(asObj(n.params).turn).status === 'interrupted')
  const stopped = frames[stop]
  const next = frames.slice(stop + 1).find((n) => n.method === 'turn/started')
  const listed = (out: ReturnType<CodexChildTracker['own']>) => out.flatMap((e) => (e.type === 'background_tasks' ? [e.live.map((t) => t.kind)] : []))

  it('is not listed once the turn ends stopped, so the session can sleep; the next turn that starts lists it again', () => {
    expect(stopped).toBeDefined()
    expect(next).toBeDefined()
    const tracker = new CodexChildTracker(S)
    expect(listed(goal.flatMap((n) => tracker.own(n)))).toEqual([['other']])
    expect(listed(tracker.own(stopped!))).toEqual([[]])
    expect(listed(tracker.own(next!))).toEqual([['other']])
  })

  it('is listed again when Codex says more of it', () => {
    const tracker = new CodexChildTracker(S)
    goal.forEach((n) => tracker.own(n))
    tracker.own(stopped!)
    expect(listed(goal.flatMap((n) => tracker.own(n)))).toEqual([['other']])
  })
})
