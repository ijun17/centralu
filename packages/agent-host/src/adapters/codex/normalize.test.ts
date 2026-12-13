import { describe, expect, it, vi } from 'vitest'
import { approvalDetailFrom, toCodexDecision } from './approvals.js'
import { asObj } from '../../kernel/json-value.js'
import { CodexChildTracker } from './child-tracker.js'
import { fileChangesOf } from './items.js'
import { CompactionMarks, normalizeNotification } from './normalize.js'
import { __resetWarningsForTest, CodexRequestInputs } from './token-readings.js'
import { recordedNotifications, recordedServerRequests } from './recorded.test-helpers.js'

const S = 'sess-1'
const n = (method: string, params?: unknown) => normalizeNotification(S, { method, params })

const dig = (v: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v)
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

  it('reasoning summaryTextDelta → reasoning_delta', () => {
    const { params, out } = real('approval', 'item/reasoning/summaryTextDelta')
    expect(out).toEqual([{ type: 'reasoning_delta', sessionId: S, text: dig(params, 'delta') }])
  })

  it('from the second paragraph on, the boundary becomes a blank line — there is nothing before the first paragraph', () => {
    expect(real('approval', 'item/reasoning/summaryPartAdded').out).toEqual([])
    expect(n('item/reasoning/summaryPartAdded', { itemId: 'rs-1', summaryIndex: 1 })).toEqual([
      { type: 'reasoning_delta', sessionId: S, text: '\n\n' },
    ])
  })

  it('the reasoning item on completed stays silent too (it would duplicate the delta)', () => {
    expect(real('approval', 'item/completed', (p) => dig(p, 'item.type') === 'reasoning').out).toEqual([])
  })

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

  it('commandExecution outputDelta → tool_output_delta', () => {
    const { params, out } = real('long-command', 'item/commandExecution/outputDelta')
    expect(out).toEqual([{ type: 'tool_output_delta', sessionId: S, callId: dig(params, 'itemId'), text: 'long-done\n' }])
  })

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

  it('a declined edit, an interrupted agent call and a failed dynamic call close as not ok and say so (#843)', () => {
    const edit = n('item/completed', { item: { type: 'fileChange', id: 'f', status: 'declined', changes: [{ path: 'src/a.ts', diff: '+1', kind: { type: 'update' } }] } })
    expect(edit[0]).toMatchObject({ type: 'tool_result', ok: false, summary: '(declined)' })
    const agent = n('item/completed', { item: { type: 'collabAgentToolCall', id: 'c', tool: 'wait', status: 'interrupted' } })
    expect(agent[0]).toMatchObject({ type: 'tool_result', ok: false, summary: '(interrupted)' })
    const dynamic = n('item/completed', { item: { type: 'dynamicToolCall', id: 'd', tool: 't', status: 'completed', success: false } })
    expect(dynamic[0]).toMatchObject({ type: 'tool_result', ok: false })
  })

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

  it('a centralu card is the command it runs, with its arguments', () => {
    const summary = (tool: string, args: unknown) =>
      (n('item/started', { item: { type: 'mcpToolCall', id: 'r0', server: 'centralu', tool, status: 'inProgress', arguments: args } })[0] as {
        summary: { tool: string; title: string }
      }).summary
    expect(summary('centralu', { action: 'propose_skill', args: { name: 'weekly-report', content: 'x' } }).tool).toBe('propose_skill')
    expect(summary('centralu', JSON.stringify({ action: 'update_centralu', args: JSON.stringify({ action: 'check' }) }))).toMatchObject({
      tool: 'update_centralu',
      title: 'check',
    })
    expect(summary('centralu', {}).tool).toBe('centralu')
    expect(summary('centralu', { action: 'mcp__x__y' }).tool).toBe('centralu')
    expect(summary('centralu', { action: 'help' }).tool).toBe('centralu')
    expect(summary('centralu_run', { command: 'propose_skill', args: { name: 'weekly-report' } }).tool).toBe('centralu_run')
  })

  it('an MCP tool call shows the server and tool name', () => {
    const { out } = real('mcp-call', 'item/started', (p) => dig(p, 'item.type') === 'mcpToolCall')
    expect(out[0]).toMatchObject({ type: 'tool_call', summary: { tool: 'ping', title: 'probe: ping' } })
  })

  it('Centralu’s own tools are drawn by what they did, with the mark the card draws them by (#730)', () => {
    const { out } = real('centralu-read', 'item/started', (p) => dig(p, 'item.server') === 'centralu' && dig(p, 'item.tool') === 'read_session')
    expect(out[0]).toMatchObject({ summary: { tool: 'read_session', title: 'centralu: read_session {tools: titles}', centralu: { tool: 'read_session' } } })
    expect((out[0] as { summary: { centralu: { label?: string } } }).summary.centralu.label).toBeUndefined()
    const sent = real('centralu-mail', 'item/started', (p) => dig(p, 'item.tool') === 'mail' && dig(p, 'item.arguments.action') === 'send')
    expect(sent.out[0]).toMatchObject({ summary: { tool: 'mail', centralu: { tool: 'mail', label: 'Sent mail' } } })
  })

  it('an action of the tools there are is drawn by its words, and the session it names by id rides apart (#2633)', () => {
    const started = (tool: string, args: unknown) => n('item/started', { item: { type: 'mcpToolCall', id: 'm2', server: 'centralu', tool, status: 'inProgress', arguments: args } })[0]
    expect(started('sessions', { action: 'read', args: { sessionId: '9b3e10f2' } })).toMatchObject({ summary: { tool: 'sessions', title: 'Read a session', centralu: { tool: 'sessions', label: 'Read a session', sessionId: '9b3e10f2' } } })
    expect(started('sessions', { action: 'start', args: '{"task":"Summarize the notes","tool":"codex"}' })).toMatchObject({ summary: { title: 'Summarize the notes (codex)', centralu: { label: 'Started a session' } } })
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
    expect(marks.admit(notice('u1'))).toBe(true)
  })
})

describe('approval request conversion (the basis for approving right from the banner)', () => {
  it('a command approval → kind=command (a shape the banner can approve directly)', () => {
    const asked = recordedServerRequests('approval').find((r) => r.method === 'item/commandExecution/requestApproval')!
    expect(approvalDetailFrom(asked.method, asked.params as Record<string, unknown>)).toEqual({ kind: 'command', command: "/bin/zsh -lc 'touch probe-1.txt'", cwd: '<cwd>' })
  })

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
    const d = approvalDetailFrom('applyPatchApproval', { fileChanges: [{ type: 'update', unified_diff: '-a\n+b\n' }] })
    expect(d).toEqual({ kind: 'file_edit', path: '(no path)', diffPreview: '', multi: false })
  })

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
    expect(toCodexDecision('always')).toBe('acceptForSession')
  })

  describe('the context window comes from modelContextWindow', () => {
    const notification = {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 't1',
        turnId: 'turn1',
        tokenUsage: {
          total: { totalTokens: 900000, inputTokens: 800000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 100000, reasoningOutputTokens: 0 },
          last: { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0 },
          modelContextWindow: 200000,
        },
      },
    }

    it('emits context_update so a percentage can be shown', () => {
      const events = n(notification.method, notification.params)
      const ctx = events.find((e) => e.type === 'context_update')
      expect(ctx).toMatchObject({ used: 1200, window: 200000, exactness: 'exact' })
    })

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

    it('a Codex that predates the rename, sending the window as contextWindow on the usage or on the notification, still gets its gauge', () => {
      const { modelContextWindow: _gone, ...usage } = notification.params.tokenUsage
      const onUsage = n(notification.method, { ...notification.params, tokenUsage: { ...usage, contextWindow: 200000 } })
      const onParams = n(notification.method, { ...notification.params, tokenUsage: usage, contextWindow: 200000 })
      expect(onUsage.find((e) => e.type === 'context_update')).toMatchObject({ used: 1200, window: 200000 })
      expect(onParams.find((e) => e.type === 'context_update')).toMatchObject({ used: 1200, window: 200000 })
    })

    it('cached input that Codex reports as more than the input it is part of is clamped, so the uncached part is never negative (#850)', () => {
      const over = { ...notification.params.tokenUsage, total: { ...notification.params.tokenUsage.total, inputTokens: 100, cachedInputTokens: 500 } }
      const usage = n(notification.method, { ...notification.params, tokenUsage: over }).find((e) => e.type === 'usage_update')
      expect(usage).toMatchObject({ tokens: { inputTokens: 0, cacheReadTokens: 100 } })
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
    expect(tracker.release('Ended with the session process')).toEqual([])
  })
})

describe('an active goal whose turn was stopped (#2027, #2248 review)', () => {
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
