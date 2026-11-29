import { describe, expect, it, afterEach, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { centraluInputId, isCentraluInputId, RETRY_NOTE, UPDATE_CONTINUE_TEXT } from './input-receipts.js'
import {
  __setSessionApiForTest,
  AGENT_REPORT_NOT_RECORDED,
  forkClaudeSession,
  listClaudeSessions,
  readClaudeHistory,
  UNSUPPORTED as CLAUDE_UNSUPPORTED,
} from './claude/history.js'
import {
  HISTORY_PAGE_TURNS,
  isUnknownMethod,
  readThreadHistory,
  threadListToSummaries,
  turnsToHistory,
  UNSUPPORTED as CODEX_UNSUPPORTED,
} from './codex/history.js'
import { normalizeMessage } from './claude/normalize.js'
import { normalizeNotification } from './codex/normalize.js'
import { HISTORY_OUTPUT_CHARS, HISTORY_TOOL_ROWS } from './history-events.js'
import { cleanTitle, stripInjectedBlocks } from './history-text.js'
import { sdk } from './claude/sdk-message.test-helpers.js'

/**
 * Loading a previous session only ever reads through **each tool's official API** (parsing a
 * transcript file is forbidden). So there are two things to guard here:
 *   1. that the conversion from the response into a conversation is correct
 *   2. that facing an older tool version backs off **without crashing**, leaving a reason behind
 */

afterEach(() => __setSessionApiForTest(undefined))

describe('claude — SDK forkSession (#677)', () => {
  // Hand-written: forkSession is a call into the SDK, which answers from the disk, not a frame
  it('copies the conversation under a new id, from the folder the original ran in', async () => {
    const calls: unknown[] = []
    __setSessionApiForTest({
      listSessions: async () => [],
      forkSession: async (id, o) => {
        calls.push([id, o])
        return { sessionId: 'new-id' }
      },
    })
    expect(await forkClaudeSession('old-id', '/work/app')).toBe('new-id')
    expect(calls).toEqual([['old-id', { dir: '/work/app' }]])
  })

  // Hand-written: an SDK without forkSession, or one that answers without an id, which no installed SDK is
  it('says so when the SDK cannot fork, or forks without a new id, rather than continuing the original', async () => {
    __setSessionApiForTest({ listSessions: async () => [] })
    await expect(forkClaudeSession('old-id', '/work/app')).rejects.toThrow('cannot fork')
    __setSessionApiForTest({ listSessions: async () => [], forkSession: async () => ({}) })
    await expect(forkClaudeSession('old-id', '/work/app')).rejects.toThrow('no session id')
  })
})

describe('claude — SDK listSessions/getSessionMessages', () => {
  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it('carries the list into summaries (title priority: user-set -> summary -> first prompt)', async () => {
    __setSessionApiForTest({
      listSessions: async () => [
        { sessionId: 'a', customTitle: 'Refactor', summary: 's', firstPrompt: 'f', lastModified: 1000, gitBranch: 'main' },
        { sessionId: 'b', summary: 'Only a summary is set', lastModified: 2000 },
        { sessionId: 'c', firstPrompt: 'Only the first prompt', lastModified: 3000, createdAt: 500 },
        { sessionId: 'd', lastModified: 4000 },
        { summary: 'Dropped without an id' },
      ],
    })
    const out = await listClaudeSessions('/p', 10)
    expect(out.map((s) => [s.externalId, s.title])).toEqual([
      ['a', 'Refactor'],
      ['b', 'Only a summary is set'],
      ['c', 'Only the first prompt'],
      ['d', 'Untitled session'],
    ])
    expect(out[0]).toMatchObject({ updatedAt: 1000, branch: 'main' })
    expect(out[2]!.createdAt).toBe(500)
  })

  /*
   * #843: an imported conversation shows each call and its output as a watched one does, not only a tool's name as a line
   * of the model's words (`Bash`). The rows are read by the live normalizer, so each call and result is the event the same
   * message gives live. Shapes as getSessionMessages gives them (SDK 0.3.263: `type`, `message`).
   */
  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it('reads tool calls and their results back as the live normalizer reads the same messages (#843)', async () => {
    const call = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Building' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'pnpm build' } }] } }
    const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'exit 0' }], is_error: false }] } }
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'user', message: { content: [{ type: 'text', text: 'Fix the build' }] } },
        call,
        result,
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed it' }] } },
        { type: 'system', message: { content: 'compact boundary' } },
      ],
    })
    const live = [...normalizeMessage(sdk(call), ''), ...normalizeMessage(sdk(result), '')].filter((e) => e.type === 'tool_call' || e.type === 'tool_result')
    expect(live.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])
    expect(await readClaudeHistory('s', '/p', 100)).toEqual([
      { role: 'user', text: 'Fix the build' },
      { role: 'assistant', text: 'Building' },
      { role: 'system', event: live[0] },
      { role: 'system', event: live[1] },
      { role: 'assistant', text: 'Fixed it' },
    ])
    expect(live[0]).toMatchObject({ callId: 'tu1', summary: { tool: 'Bash', title: 'pnpm build' }, input: { command: 'pnpm build' } })
    expect(live[1]).toMatchObject({ callId: 'tu1', ok: true, summary: 'exit 0' })
  })

  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it('strips blocks the tool injected and keeps only the person\'s own words', async () => {
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
        { type: 'user', message: { content: '<local-command-stdout>ok</local-command-stdout>' } },
        { type: 'user', message: { content: 'Caveat: The messages below were generated by the user' } },
        { type: 'user', message: { content: '<ide_opened_file>a.ts</ide_opened_file>\n\nTake a look at this too' } },
        { type: 'user', message: { content: 'This is really my message' } },
      ],
    })
    expect(await readClaudeHistory('s', '/p', 100)).toEqual([
      { role: 'user', text: 'Take a look at this too' },
      { role: 'user', text: 'This is really my message' },
    ])
  })

  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it("marks the inputs Centralu wrote by the id it gave them, and drops the CLI's line where a turn was stopped (#1618 review)", async () => {
    const note = '[Centralu] Centralu on this machine was updated while your turn was running. Continue where you stopped.'
    // The CLI keeps the id a stream-json input names as the line's uuid (measured, CLI 2.1.296); its own lines get random ones
    const ours = centraluInputId()
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'user', uuid: centraluInputId(), message: { content: 'Make ten Bash calls' } },
        { type: 'assistant', uuid: randomUUID(), message: { id: 'synthetic-1', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } },
        { type: 'user', uuid: ours, message: { content: [{ type: 'text', text: note }] } },
        { type: 'user', uuid: randomUUID(), message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
        { type: 'user', uuid: randomUUID(), message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } },
        { type: 'user', uuid: randomUUID(), message: { content: 'typed in a terminal' } },
      ],
    })
    expect(await readClaudeHistory('s', '/p', 100)).toEqual([
      { role: 'user', text: 'Make ten Bash calls', sent: true },
      { role: 'assistant', text: 'No response requested.' },
      { role: 'user', text: note, sent: true },
      { role: 'user', text: 'typed in a terminal' },
    ])
    expect([isCentraluInputId(ours), isCentraluInputId(randomUUID()), isCentraluInputId(undefined)]).toEqual([true, false, false])
  })

  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it("knows Centralu's Continue note by its text where the line lacks the id, and says why (#1626 review)", async () => {
    // Another CLI version, or a transcript a crash left without the id: the row's uuid is a random one
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'user', uuid: randomUUID(), message: { content: 'Make ten Bash calls' } },
        { type: 'user', uuid: randomUUID(), message: { content: [{ type: 'text', text: UPDATE_CONTINUE_TEXT }] } },
        { type: 'user', uuid: randomUUID(), message: { content: 'typed in a terminal' } },
      ],
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await readClaudeHistory('s', '/p', 100)).toEqual([
        { role: 'user', text: 'Make ten Bash calls' },
        { role: 'user', text: UPDATE_CONTINUE_TEXT, sent: true },
        { role: 'user', text: 'typed in a terminal' },
      ])
      expect(log.mock.calls.flat().join(' ')).toContain('does not keep it')
      // With the id there is nothing to say
      log.mockClear()
      __setSessionApiForTest({
        listSessions: async () => [],
        getSessionMessages: async () => [{ type: 'user', uuid: centraluInputId(), message: { content: UPDATE_CONTINUE_TEXT } }],
      })
      expect(await readClaudeHistory('s', '/p', 100)).toEqual([{ role: 'user', text: UPDATE_CONTINUE_TEXT, sent: true }])
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it("knows Centralu's Continue note in a Codex thread by its text, as that tool keeps no id of ours (#1626 review)", () => {
    const out = turnsToHistory([{ items: [{ type: 'userMessage', content: [{ type: 'input_text', text: 'Run the tests' }] }, { type: 'userMessage', content: [{ type: 'input_text', text: UPDATE_CONTINUE_TEXT }] }] }], 10)
    expect(out).toEqual([{ role: 'user', text: 'Run the tests' }, { role: 'user', text: UPDATE_CONTINUE_TEXT, sent: true }])
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it("knows the host's retry note after a turn the provider ended for capacity by its text too, in a Codex thread (#1693)", () => {
    const out = turnsToHistory([{ items: [{ type: 'userMessage', content: [{ type: 'input_text', text: 'Run the tests' }] }, { type: 'userMessage', content: [{ type: 'input_text', text: RETRY_NOTE }] }] }], 10)
    expect(out).toEqual([{ role: 'user', text: 'Run the tests' }, { role: 'user', text: RETRY_NOTE, sent: true }])
  })

  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it("keeps a compaction as a marker, where its summary was, rather than as the person's words (#843)", async () => {
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'user', message: { role: 'user', content: 'Start the work' } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Working on it' }] } },
        {
          type: 'user',
          message: {
            role: 'user',
            content:
              'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n1. Primary Request',
          },
        },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Continuing' }] } },
      ],
    })
    expect(await readClaudeHistory('s', '/p', 100)).toEqual([
      { role: 'user', text: 'Start the work' },
      { role: 'assistant', text: 'Working on it' },
      { role: 'system', event: { type: 'compaction', sessionId: '', failed: false } },
      { role: 'assistant', text: 'Continuing' },
    ])
  })

  /*
   * #843: getSessionMessages keeps no `tool_use_result`, so an agent's result read back is the text meant for
   * the model (the launch notice of a background agent, the hand-back preamble of a foreground one; shapes from
   * claude/subagent.test.ts). The card says the report is not in the record instead, keeping nothing as output.
   */
  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it("does not put the text meant for the model on an agent's card", async () => {
    const launch = 'Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: a19ec1fdf94e35cfc'
    const handBack = "[Subagent hand-back] The text below is the final report of a subagent this session started.\n\nI'm done."
    const result = (id: string, text: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bg', name: 'Agent', input: { description: 'Review', run_in_background: true } }] } },
        result('bg', launch),
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'fg', name: 'Task', input: { description: 'Fix' } }] } },
        result('fg', handBack),
        // A call before the rows read: known by its text alone
        result('early', launch),
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'sh', name: 'Bash', input: { command: 'ls' } }] } },
        result('sh', 'a.txt'),
      ],
    })
    const results = (await readClaudeHistory('s', '/p', 100)).flatMap((h) => (h.role === 'system' && h.event.type === 'tool_result' ? [h.event] : []))
    expect(results.map((e) => [e.callId, e.summary, e.output])).toEqual([
      ['bg', `(${AGENT_REPORT_NOT_RECORDED})`, undefined],
      ['fg', `(${AGENT_REPORT_NOT_RECORDED})`, undefined],
      ['early', `(${AGENT_REPORT_NOT_RECORDED})`, undefined],
      ['sh', 'a.txt', 'a.txt'],
    ])
  })

  // Hand-written: a malformed row on purpose, which no run writes
  it('a row in a shape the reader does not expect costs that row, not the import (#843 review)', async () => {
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async () => [
        { type: 'assistant', message: { content: 'a body as text' } },
        { type: 'assistant', message: { content: { type: 'text', text: 'an object' } } },
        { type: 'assistant', message: null },
        { type: 'assistant', message: 'a message as text' },
        { type: 'assistant', message: { content: [null, 5, 'x', { type: 'text', text: 'kept' }] } },
        { type: 'user', message: { content: { type: 'tool_result' } } },
        { type: 'user', message: { content: [null, { type: 'text', text: 'asked' }] } },
      ],
    })
    expect(await readClaudeHistory('s', '/p', 100)).toEqual([
      { role: 'assistant', text: 'a body as text' },
      { role: 'assistant', text: 'a message as text' },
      { role: 'assistant', text: 'kept' },
      { role: 'user', text: 'asked' },
    ])
  })

  /*
   * #1006: the SDK's `limit` slices from the start (SDK 0.3.263: the whole transcript read, then `offset..offset +
   * limit`), which this fake does too. The reader gave the oldest rows, so a catch-up past 600 rows never matched.
   */
  // Hand-written: the SDK reads a conversation from its transcript on disk (listSessions, getSessionMessages), which no frame recording holds
  it('keeps the newest lines of a long conversation, counting words and compactions, not tool rows', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => [
      { type: 'user', message: { content: [{ type: 'text', text: `q${i}` }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'a' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: `a${i}` }] } },
    ]).flat()
    __setSessionApiForTest({
      listSessions: async () => [],
      getSessionMessages: async (_id, o) => {
        const from = Number(o?.offset ?? 0)
        return typeof o?.limit === 'number' && o.limit > 0 ? rows.slice(from, from + o.limit) : rows.slice(from)
      },
    })
    const out = await readClaudeHistory('s', '/p', 3)
    expect(out.map((h) => (h.role === 'system' ? `${h.event.type}:${(h.event as { callId?: string }).callId}` : h.text))).toEqual([
      'a8', 'q9', 'tool_call:t9', 'tool_result:t9', 'a9',
    ])
  })

  // Hand-written: an older SDK on purpose, without the function
  it('an older SDK (missing the function) leaves a reason instead of throwing', async () => {
    __setSessionApiForTest(null)
    await expect(listClaudeSessions('/p', 10)).rejects.toThrow(CLAUDE_UNSUPPORTED)
    await expect(readClaudeHistory('s', '/p', 10)).rejects.toThrow(CLAUDE_UNSUPPORTED)
  })

  // Hand-written: a broken answer on purpose
  it('does not break even when the response is not an array', async () => {
    __setSessionApiForTest({
      listSessions: async () => null as never,
      getSessionMessages: async () => undefined as never,
    })
    expect(await listClaudeSessions('/p', 10)).toEqual([])
    expect(await readClaudeHistory('s', '/p', 10)).toEqual([])
  })
})

describe('codex — thread/list · thread/read', () => {
  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('carries the thread list into summaries (converts a second-based timestamp to ms)', () => {
    const out = threadListToSummaries(
      [
        { id: 't1', preview: 'Fix the tests', updatedAt: 1_700_000_000, createdAt: 1_699_999_000, cwd: '/p' },
        { id: 't2', recencyAt: 1_700_000_500, cwd: '/p' },
        { id: 't3', preview: 'A different folder', cwd: '/other' }, // Filtered on our side even if the server did not filter it
        { preview: 'No id', cwd: '/p' },
      ],
      '/p',
    )
    expect(out).toEqual([
      { externalId: 't1', title: 'Fix the tests', updatedAt: 1_700_000_000_000, createdAt: 1_699_999_000_000 },
      { externalId: 't2', title: 'Untitled session', updatedAt: 1_700_000_500_000, createdAt: undefined },
    ])
  })

  /*
   * #843: every item but the words is read by the live normalizer, as if it had started and completed while the app
   * watched, so a command leaves its card as it does live, and an item kind Codex adds later leaves the card it would
   * leave live. Reasoning is not part of a conversation read back. Item shapes from generated/v2/ThreadItem.ts.
   */
  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('reads the words, and every other item as the live normalizer reads it (#843)', () => {
    const command = { type: 'commandExecution', id: 'c1', command: 'pnpm test', cwd: '/p', status: 'completed', aggregatedOutput: 'ok', exitCode: 0 }
    const future = { type: 'future_item_type', id: 'f1', title: 'does not crash even though it is unknown' }
    const out = turnsToHistory(
      [
        {
          startedAt: 1_700_000_000,
          items: [
            { type: 'userMessage', content: [{ type: 'input_text', text: 'Run the tests' }] },
            { type: 'reasoning', summary: ['thinking'], content: [] },
            command,
            { type: 'agentMessage', text: 'All tests passed' },
            future,
          ],
        },
      ],
      100,
    )
    const live = (item: object) =>
      ['item/started', 'item/completed']
        .flatMap((method) => normalizeNotification('', { method, params: { item } }))
        .filter((e) => e.type === 'tool_call' || e.type === 'tool_result')
        .map((event) => ({ role: 'system', event, ts: 1_700_000_000_000 }))
    expect(out).toEqual([
      { role: 'user', text: 'Run the tests', ts: 1_700_000_000_000 },
      ...live(command),
      { role: 'assistant', text: 'All tests passed', ts: 1_700_000_000_000 },
      ...live(future),
    ])
    expect(out[1]).toMatchObject({ event: { type: 'tool_call', callId: 'c1', summary: { tool: 'Bash', title: 'pnpm test' }, input: { command: 'pnpm test', cwd: '/p' } } })
    expect(out[2]).toMatchObject({ event: { type: 'tool_result', callId: 'c1', ok: true, summary: 'ok' } })
  })

  /*
   * #303: the shape thread/read gave on codex-cli 0.160.0 (scripts/probe-codex-compaction.mts, 2026-10-04). A manual
   * compaction is a turn of its own holding only the item; an automatic one opens the turn that triggered it, ahead
   * of its userMessage. Without this the marker a live compaction leaves was missing from every imported conversation.
   */
  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('keeps a compaction as a marker, where it ran (manual and automatic)', () => {
    const out = turnsToHistory(
      [
        { startedAt: 1, items: [{ type: 'userMessage', content: [{ type: 'text', text: 'ready?' }] }, { type: 'agentMessage', text: 'ready' }] },
        { startedAt: 2, items: [{ type: 'contextCompaction', id: 'c1' }] },
        {
          startedAt: 3,
          items: [
            { type: 'contextCompaction', id: 'c2' },
            { type: 'userMessage', content: [{ type: 'text', text: 'and now?' }] },
            { type: 'agentMessage', text: 'after' },
          ],
        },
      ],
      100,
    )
    expect(out).toEqual([
      { role: 'user', text: 'ready?', ts: 1000 },
      { role: 'assistant', text: 'ready', ts: 1000 },
      { role: 'system', event: { type: 'compaction', sessionId: '', failed: false }, ts: 2000 },
      { role: 'system', event: { type: 'compaction', sessionId: '', failed: false }, ts: 3000 },
      { role: 'user', text: 'and now?', ts: 3000 },
      { role: 'assistant', text: 'after', ts: 3000 },
    ])
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('keeps the most recent conversation past the limit (trims the older side)', () => {
    const turns = [
      {
        items: Array.from({ length: 10 }, (_, i) => ({ type: 'agentMessage', text: `m${i}` })),
      },
    ]
    expect(turnsToHistory(turns, 3).map((m) => (m.role === 'system' ? m.event.type : m.text))).toEqual(['m7', 'm8', 'm9'])
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it("counts the words and compactions toward the limit; a turn's tool rows ride along, an older turn's are cut (#843)", () => {
    const turn = (i: number) => ({
      items: [
        { type: 'userMessage', content: [{ type: 'text', text: `q${i}` }] },
        { type: 'commandExecution', id: `c${i}`, command: 'ls', status: 'completed', aggregatedOutput: 'a' },
        { type: 'agentMessage', text: `a${i}` },
      ],
    })
    const lines = (n: number) =>
      turnsToHistory([turn(0), turn(1), turn(2)], n).map((m) => (m.role === 'system' ? `${m.event.type}:${(m.event as { callId?: string }).callId}` : m.text))
    expect(lines(3)).toEqual(['a1', 'q2', 'tool_call:c2', 'tool_result:c2', 'a2'])
    expect(lines(4)).toEqual(['q1', 'tool_call:c1', 'tool_result:c1', 'a1', 'q2', 'tool_call:c2', 'tool_result:c2', 'a2'])
    expect(lines(0)).toEqual([])
    expect(lines(100)).toHaveLength(12)
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('keeps the newest calls up to the row cap, and cuts a long output, in one import (#843 review)', () => {
    const calls = Array.from({ length: HISTORY_TOOL_ROWS }, (_, i) => ({ type: 'commandExecution', id: `c${i}`, command: 'ls', status: 'completed', aggregatedOutput: i === HISTORY_TOOL_ROWS - 1 ? 'x'.repeat(HISTORY_OUTPUT_CHARS * 3) : 'a' }))
    const out = turnsToHistory([{ items: [{ type: 'userMessage', content: [{ type: 'text', text: 'go' }] }, ...calls, { type: 'agentMessage', text: 'done' }] }], 100)
    const tools = out.flatMap((h) => (h.role === 'system' && h.event.type !== 'compaction' ? [h.event] : []))
    expect(tools).toHaveLength(HISTORY_TOOL_ROWS)
    // The newest half of the calls, each with its result
    expect(tools[0]).toMatchObject({ type: 'tool_call', callId: `c${HISTORY_TOOL_ROWS / 2}` })
    expect(out[0]).toEqual({ role: 'user', text: 'go' })
    expect(out.at(-1)).toEqual({ role: 'assistant', text: 'done' })
    const long = tools.at(-1) as { output: string; summary: string }
    expect(long.output.length).toBeLessThan(HISTORY_OUTPUT_CHARS + 100)
    expect(long.output).toMatch(/the rest was not read back: 60000 characters in all\)$/)
    expect(long.summary).toHaveLength(2000)
  })

  // Hand-written: a malformed answer on purpose
  it('gives an empty conversation when turns is missing or malformed', () => {
    expect(turnsToHistory(undefined, 10)).toEqual([])
    expect(turnsToHistory([null, { items: 'not an array' }], 10)).toEqual([])
    expect(threadListToSummaries(undefined, '/p')).toEqual([])
  })

  // Hand-written: an older Codex on purpose, which answers "unknown method"
  it('recognizes an older codex\'s "unknown method" response', () => {
    expect(isUnknownMethod(new Error('Method not found'))).toBe(true)
    expect(isUnknownMethod(new Error('JSON-RPC error -32601'))).toBe(true)
    expect(isUnknownMethod(new Error('unknown method thread/list'))).toBe(true)
    // A real failure must not be hidden as "unsupported" — the user needs to see the actual cause
    expect(isUnknownMethod(new Error('EACCES: permission denied'))).toBe(false)
    expect(CODEX_UNSUPPORTED).toMatch(/update/)
  })
})

describe('stripping injected blocks (measured: a title once came out as <system_instruction>)', () => {
  it('strips only the block and keeps the person\'s words that follow it', () => {
    expect(
      stripInjectedBlocks('<ide_opened_file>The user opened /a/b.ts</ide_opened_file>\n\nFix this file'),
    ).toBe('Fix this file')
    expect(stripInjectedBlocks('before\n<system-reminder>background info</system-reminder>\nafter')).toBe('before\n\nafter')
  })

  it('with no closing tag, treats everything from that point on as machine text', () => {
    expect(stripInjectedBlocks('real question\n<system_instruction>\nYou are working inside…')).toBe('real question')
  })

  it('an empty string once stripped means nothing is left — the caller drops that line', () => {
    expect(stripInjectedBlocks('<command-name>/clear</command-name>')).toBe('')
    expect(stripInjectedBlocks('Caveat: The messages below were generated by the user')).toBe('')
  })

  it('a title keeps only the first line after stripping, and is trimmed if too long', () => {
    expect(cleanTitle('<system_instruction>You are working inside Conductor</system_instruction>\nworktree question')).toBe(
      'worktree question',
    )
    expect(cleanTitle('a'.repeat(200), 10)).toBe(`${'a'.repeat(9)}…`)
    expect(cleanTitle('<command-name>/clear</command-name>')).toBe('')
  })

  it("strips the block leading an ACP tool's first prompt only where it leads, closed or cut short", () => {
    expect(stripInjectedBlocks('<cc>\nThe builder role.\n</cc>fix the build')).toBe('fix the build')
    expect(cleanTitle('<cc>\nThe builder role. Use the centr')).toBe('')
    expect(stripInjectedBlocks('mail <cc>\nbob\n</cc> too')).toBe('mail <cc>\nbob\n</cc> too')
    expect(stripInjectedBlocks('<cc>bob</cc> is copied')).toBe('<cc>bob</cc> is copied')
  })

  it('leaves angle-bracket text the model actually wrote untouched', () => {
    expect(stripInjectedBlocks('<div>this is about code</div>')).toBe('<div>this is about code</div>')
  })
})

/*
 * Codex history without full-history hydration (#342). Measured (codex-cli 0.160.0, gpt-5.6-luna, 2026-10-05): on a
 * paginated thread `thread/read` with turns answered 1,205 KB in one line and sent a deprecationNotice; `thread/turns/list`
 * pages newest first with `nextCursor`, and `itemsView: 'full'` carries the same items, `contextCompaction` included
 * (`summary` left it out). The fake below pages a thread the same way.
 */
describe('codex history read in pages (#342)', () => {
  /** A thread of `n` turns, oldest first: each a question and an answer, with a manual compaction as turn 5 */
  const thread = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      i === 5
        ? { id: `t${i}`, startedAt: i, status: 'completed', items: [{ type: 'contextCompaction', id: 'c' }] }
        : {
            id: `t${i}`,
            startedAt: i,
            status: 'completed',
            items: [
              { type: 'userMessage', content: [{ type: 'text', text: `q${i}` }] },
              { type: 'commandExecution', command: 'seq 1 40000', aggregatedOutput: '…' },
              { type: 'agentMessage', text: `a${i}` },
            ],
          },
    )

  /** An app-server that pages `turns` newest first, as 0.160.0 does; `calls` records what was asked */
  function pager(turns: unknown[], opts: { pages?: boolean; read?: boolean } = {}) {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const request = async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'thread/turns/list') {
        if (opts.pages === false) throw new Error('JSON-RPC error -32601: Method not found')
        const newest = [...turns].reverse()
        const from = typeof params.cursor === 'string' ? Number(params.cursor) : 0
        const size = Number(params.limit)
        const data = newest.slice(from, from + size)
        return { data, nextCursor: from + size < newest.length ? String(from + size) : null, backwardsCursor: null }
      }
      if (method === 'thread/read' && opts.read !== false) return { thread: { id: 'x', turns: params.includeTurns ? turns : [] } }
      throw new Error('JSON-RPC error -32601: Method not found')
    }
    return { request, calls }
  }

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('reads the newest pages until it has the lines it needs, and gives what the whole read gave', async () => {
    const turns = thread(40)
    const { request, calls } = pager(turns)
    // Two lines a turn: this many lines need a page and a half, so two pages, not all of them
    const limit = 3 * HISTORY_PAGE_TURNS
    const out = await readThreadHistory(request, 'x', limit)
    expect(out).toEqual(turnsToHistory(turns, limit))
    expect(calls.map((c) => c.method)).toEqual(['thread/turns/list', 'thread/turns/list'])
    expect(calls[0]!.params).toEqual({ threadId: 'x', limit: HISTORY_PAGE_TURNS, sortDirection: 'desc', itemsView: 'full' })
    expect(calls[1]!.params).toMatchObject({ cursor: String(HISTORY_PAGE_TURNS) })
    expect(calls.some((c) => c.method === 'thread/read')).toBe(false)
  })

  // Hand-written: thread/list and thread/read are asked only by an import, which no Codex scenario runs yet (recordable: a scenario that imports a thread)
  it('keeps the compaction marker where it ran, across pages, and reads to the first turn when asked for more', async () => {
    const turns = thread(23)
    const { request, calls } = pager(turns)
    const out = await readThreadHistory(request, 'x', 600)
    expect(out).toEqual(turnsToHistory(turns, 600))
    expect(out.filter((m) => m.role === 'system' && m.event.type === 'compaction')).toEqual([
      { role: 'system', event: { type: 'compaction', sessionId: '', failed: false }, ts: 5000 },
    ])
    expect(calls).toHaveLength(Math.ceil(23 / HISTORY_PAGE_TURNS))
  })

  // Hand-written: an older Codex on purpose, without thread/turns/list
  it('reads the whole thread the old way on a Codex without thread/turns/list', async () => {
    const turns = thread(12)
    const { request, calls } = pager(turns, { pages: false })
    expect(await readThreadHistory(request, 'x', 200)).toEqual(turnsToHistory(turns, 200))
    expect(calls.map((c) => c.method)).toEqual(['thread/turns/list', 'thread/read'])
    expect(calls[1]!.params).toEqual({ threadId: 'x', includeTurns: true })
  })

  // Hand-written: an older Codex, and failures, on purpose
  it('a Codex with neither says why; a thread no message reached is empty; another failure is thrown', async () => {
    await expect(readThreadHistory(pager([], { pages: false, read: false }).request, 'x', 10)).rejects.toThrow(CODEX_UNSUPPORTED)
    const notYet = async () => {
      throw new Error('thread 01a1 is not materialized yet; thread/turns/list is unavailable before first user message')
    }
    expect(await readThreadHistory(notYet, 'x', 10)).toEqual([])
    const broken = async () => {
      throw new Error('no rollout found for thread id x')
    }
    await expect(readThreadHistory(broken, 'x', 10)).rejects.toThrow('no rollout found')
  })
})
