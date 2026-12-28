import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../acp/fake-peer.test-helpers.js'
import type { InputReports } from '../contract.js'
import { grokProfile } from './index.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const ALLOWED = { outcome: { outcome: 'selected', optionId: 'once' } }
const REFUSED = { outcome: { outcome: 'cancelled' } }

async function opened(resumeExternalId?: string, onLoad?: (peer: FakeAcpPeer) => void) {
  const peer = new FakeAcpPeer((method, _params, self) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses', models: { availableModels: [{}, { modelId: 'other' }, { modelId: 'm', _meta: { totalContextTokens: 200_000 } }] }, configOptions: [{ id: 'model', category: 'model', currentValue: 'm', options: [{ value: 'm', name: 'M' }] }] } }
    if (method === 'session/load') onLoad?.(self)
    return method === 'session/prompt' ? { hold: true } : { result: {} }
  })
  const events: NormalizedEvent[] = []
  const waiting: { n: number; pick(e: NormalizedEvent): boolean; resolve(e: NormalizedEvent): void }[] = []
  const event = (pick: (e: NormalizedEvent) => boolean, n = 1) =>
    new Promise<NormalizedEvent>((resolve) => {
      const seen = events.filter(pick)[n - 1]
      if (seen) resolve(seen)
      else waiting.push({ n, pick, resolve })
    })
  const dropped: string[] = []
  const inputs: InputReports = { took: () => {}, lost: () => {}, dropped: (ids) => void dropped.push(...ids) }
  const profile = { ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true, inputs, ...(resumeExternalId ? { resumeExternalId } : {}) }, (e) => {
    events.push(e)
    for (const w of waiting) if (events.filter(w.pick).length >= w.n) w.resolve(e)
  })
  const tell = (method: string, params: object) => peer.write({ jsonrpc: '2.0', method, params: { sessionId: 'ses', ...params } })
  return {
    peer,
    events,
    session,
    dropped,
    event,
    runs: (id?: string, sessionId = 'ses') => tell('_x.ai/queue/changed', { sessionId, entries: [], ...(id ? { runningPromptId: id } : {}) }),
    ends: (id: string, how: object = { stop_reason: 'end_turn' }) => tell('_x.ai/session_notification', { update: { sessionUpdate: 'turn_completed', prompt_id: id, ...how } }),
    answered: (input: number, output: number, cached = 0, sessionId = 'ses', written = 0) => tell('_x.ai/session_notification', { sessionId, update: { sessionUpdate: 'response_completed', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cached, cache_creation_input_tokens: written } } }),
    compacts: (update: object) => tell('_x.ai/session_notification', { update }),
    says: (text: string) => peer.update('ses', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }),
    answers: (stopReason: string) => peer.release('session/prompt', { result: { stopReason } }),
    asks: () => peer.ask('session/request_permission', { sessionId: 'ses', toolCall: { toolCallId: 'c', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } }, options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }] }),
    prompted: (text: string) => peer.next((m) => m.method === 'session/prompt' && JSON.stringify(m).includes(text)),
    count: (method: string) => peer.methods().filter((m) => m === method).length,
    turns: () => events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.state === 'working' ? 'working' : (e.reason ?? e.state)] : e.type === 'error' ? ['error'] : [])),
  }
}

const working = (e: NormalizedEvent) => e.type === 'state_change' && e.state === 'working'
const over = (e: NormalizedEvent) => e.type === 'turn_complete' || e.type === 'error' || (e.type === 'state_change' && e.state === 'waiting_input')

describe('a turn Grok begins itself', () => {
  it('begins, answers its requests and ends as any other, and names no input', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    expect(await w.asks()).toEqual(ALLOWED)
    w.runs('task-1')
    w.answered(7, 3)
    w.ends('task-1', { stop_reason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3 } })
    await w.event(over)
    expect(w.turns()).toEqual(['working', 'end'])
    expect(w.session.turnInputs?.()).toEqual([])
    expect(w.events.filter((e) => e.type === 'usage_update')).toMatchObject([{ tokens: { inputTokens: 7, outputTokens: 3 } }])
    await w.session.dispose()
  })

  it('that begins before the answer to our prompt is read begins once that turn has ended', async () => {
    const w = await opened()
    w.session.send('one')
    await w.prompted('one')
    w.runs('ours')
    w.ends('ours')
    w.runs('task-1')
    w.answers('end_turn')
    await w.event(working, 2)
    expect(w.turns()).toEqual(['working', 'end', 'working'])
    w.ends('task-1')
    await w.event(over, 2)
    await w.session.dispose()
  })

  it('that arrives in one piece with the answer to our prompt keeps its own rows', async () => {
    const w = await opened()
    w.session.send('one')
    const { id } = await w.prompted('one')
    const line = (m: object) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`
    const update = (u: object) => line({ method: 'session/update', params: { sessionId: 'ses', update: u } })
    const call = { sessionUpdate: 'tool_call', toolCallId: 'c', kind: 'execute', title: 'ls', status: 'in_progress', rawInput: { command: 'ls' } }
    w.peer.stdout.write(
      line({ method: '_x.ai/queue/changed', params: { sessionId: 'ses', runningPromptId: 'task-1' } }) +
        line({ id, result: { stopReason: 'end_turn' } }) +
        update(call) +
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' }) +
        line({ method: '_x.ai/session_notification', params: { sessionId: 'ses', update: { sessionUpdate: 'turn_completed', prompt_id: 'task-1', stop_reason: 'end_turn' } } }),
    )
    await w.event(over, 2)
    const kinds = w.events.map((e) => (e.type === 'state_change' ? e.state : e.type)).filter((k) => ['working', 'turn_complete', 'tool_call', 'tool_result'].includes(k))
    expect(kinds).toEqual(['working', 'turn_complete', 'working', 'tool_call', 'tool_result', 'turn_complete'])
    await w.session.dispose()
  })

  it('goes before what a person sent meanwhile, which then runs', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    w.session.send('next', { byPerson: true })
    expect(w.session.queuedInputs?.()).toBe(1)
    expect(await w.asks()).toEqual(ALLOWED)
    expect([w.count('session/prompt'), w.count('session/cancel')]).toEqual([0, 0])
    w.ends('task-1')
    await w.prompted('next')
    expect(w.turns()).toEqual(['working', 'end', 'working'])
    await w.session.dispose()
  })

  it('goes before what waited already when it began', async () => {
    const w = await opened()
    w.session.send('one')
    await w.prompted('one')
    w.session.send('next')
    w.runs('task-1')
    w.answers('end_turn')
    await w.event(working, 2)
    expect(await w.asks()).toEqual(ALLOWED)
    expect(w.count('session/prompt')).toBe(1)
    w.ends('task-1')
    await w.prompted('next')
    await w.session.dispose()
  })

  it('that crossed with our prompt keeps its text apart from the answer', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    w.session.send('two')
    w.ends('task-1')
    await w.prompted('two')
    w.runs('task-2')
    w.says('the second build is done')
    w.ends('task-2')
    w.runs('ours')
    w.says('answer to two')
    await w.event((e) => e.type === 'message_delta', 2)
    w.ends('ours')
    w.answers('end_turn')
    await w.event(over, 2)
    const texts = w.events.flatMap((e) => (e.type === 'message_delta' ? [e] : []))
    expect(texts.map((e) => e.text)).toEqual(['the second build is done', 'answer to two'])
    expect(new Set(texts.map((e) => e.messageId)).size).toBe(2)
    await w.session.dispose()
  })

  it('a message written to its open question stops it and runs next', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    void w.peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'q', questions: [{ question: 'Which?', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] })
    await w.event((e) => e.type === 'question_request')
    w.session.send('neither', { byPerson: true })
    await w.peer.next((m) => m.method === 'session/cancel')
    w.ends('task-1', { stop_reason: 'cancelled' })
    await w.prompted('neither')
    await w.session.dispose()
  })

  it.each([
    ['says no reason', {}, false, ['working', 'end']],
    ['never comes after a Stop', null, true, ['working', 'interrupted']],
  ])('whose end %s is still over', async (_what, how, stop, turns) => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    if (stop) w.session.interrupt()
    if (how) w.ends('task-1', how)
    else w.runs()
    await w.event(over)
    expect(w.turns()).toEqual(turns)
    await w.session.dispose()
  })

  it('a Stop ends, telling Grok it is one, and what waited is given back', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    const id = '00000000-0000-4000-8000-000000000001'
    w.session.send('next', { id })
    w.session.interrupt()
    expect(await w.asks()).toEqual(REFUSED)
    const cancel = await w.peer.next((m) => m.method === 'session/cancel')
    expect(cancel.params).toEqual({ sessionId: 'ses', _meta: { cancelTrigger: 'stop' } })
    w.ends('task-1', { stop_reason: 'cancelled' })
    await w.event(over)
    expect(w.turns()).toEqual(['working', 'interrupted'])
    expect(w.dropped).toEqual([id])
    expect(w.count('session/prompt')).toBe(0)
    await w.session.dispose()
  })

  it('that crossed with our prompt: a Stop ends it and then our prompt, which Grok had queued', async () => {
    const w = await opened()
    w.session.send('one')
    await w.prompted('one')
    w.runs('task-1')
    expect(await w.asks()).toEqual(ALLOWED)
    w.session.interrupt()
    await w.peer.next((m) => m.method === 'session/cancel')
    w.says('still in its own turn')
    expect(await w.asks()).toEqual(REFUSED)
    const before = w.count('session/cancel')
    w.ends('task-1', { stop_reason: 'cancelled' })
    w.runs('ours')
    w.ends('ours', { stop_reason: 'cancelled' })
    w.answers('cancelled')
    await w.event(over)
    expect(w.count('session/cancel')).toBe(before + 1)
    expect(w.turns()).toEqual(['working', 'interrupted'])
    await w.session.dispose()
  })

  it.each([
    ['another of its turns', 'task-2', ['working', 'end', 'working']],
    ['nothing', undefined, ['working', 'end']],
  ])('whose end never came is over once Grok says it runs %s', async (_what, next, turns) => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    w.runs(next)
    w.ends('task-1')
    await w.event(over)
    await w.asks()
    expect(w.turns()).toEqual(turns)
    await w.session.dispose()
  })

  it.each([
    ['a limit', { stop_reason: 'rate_limit', error: { code: -32003, message: 'Rate limited', data: 'status 429' } }, { reason: 'rate_limited' }],
    ['a refusal that says no more', { stop_reason: 'error', error: { code: -32603, message: 'no' } }, undefined],
    ['spent money', { stop_reason: 'error', error: { code: -32603, message: 'Internal error', data: { http_status: 402 } } }, { reason: 'usage_limit', credits: true }],
  ])('that ends in %s is a failed turn with the reason our own would have', async (_what, how, data) => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    w.ends('task-1', how)
    expect(await w.event((e) => e.type === 'error')).toMatchObject({ error: { code: 'internal', ...(data ? { data } : {}) } })
    await w.session.dispose()
  })

  it('is a crash when the process dies in it', async () => {
    const w = await opened()
    w.runs('task-1')
    await w.event(working)
    w.peer.exit(1)
    expect(await w.event((e) => e.type === 'error')).toMatchObject({ error: { code: 'adapter_crashed' } })
  })

  it("is not begun by a sub-agent's turn, nor by one said while a conversation is reopened", async () => {
    const w = await opened('ses', (peer) => peer.write({ jsonrpc: '2.0', method: '_x.ai/queue/changed', params: { sessionId: 'ses', runningPromptId: 'old' } }))
    w.runs('child-turn', 'child')
    await w.asks()
    expect(w.turns()).toEqual([])
    await w.session.dispose()
  })
})

describe('what Grok says after each answer of a model', () => {
  it("is the size of the context and adds to the tokens, a sub-agent's answer to the tokens alone", async () => {
    const w = await opened()
    w.session.send('one')
    await w.prompted('one')
    w.answered(1_000, 20, 500)
    w.answered(9_000, 100, 0, 'child')
    w.answered(1_200, 30, 1_500, 'ses', 400)
    w.answers('end_turn')
    await w.event(over)
    expect(w.events.filter((e) => e.type === 'context_update')).toEqual([1_520, 3_130].map((used) => ({ type: 'context_update', sessionId: 's', used, window: 200_000, exactness: 'exact' })))
    const usage = w.events.flatMap((e) => (e.type === 'usage_update' ? [e] : []))
    expect(usage.map((e) => e.request?.agent)).toEqual([undefined, 'child', undefined])
    expect(usage.at(-1)?.tokens).toEqual({ inputTokens: 11_200, outputTokens: 150, cacheReadTokens: 2_000, cacheCreationTokens: 400 })
    await w.session.dispose()
  })

  it.each([
    ['ended in an error', { sessionUpdate: 'auto_compact_failed', error: 'no answer' }, [{ failed: true, reason: 'no answer', trigger: 'auto' }]],
    ['ended with no reason given', { sessionUpdate: 'auto_compact_failed', error: { code: 1 } }, [{ failed: true, trigger: 'auto' }]],
    ['was cancelled', { sessionUpdate: 'auto_compact_cancelled' }, []],
  ])('says a compaction runs until it %s', async (_what, update, lines) => {
    const w = await opened()
    w.session.send('one')
    await w.prompted('one')
    w.compacts({ sessionUpdate: 'auto_compact_started', reason: 'Context window 85% full' })
    w.compacts(update)
    await w.event((e) => e.type === 'activity' && e.activity === null)
    w.answers('end_turn')
    await w.event(over)
    expect(w.events.flatMap((e) => (e.type === 'activity' ? [e.activity] : []))).toEqual(['compacting', null])
    expect(w.events.filter((e) => e.type === 'compaction')).toEqual(lines.map((l) => ({ type: 'compaction', sessionId: 's', ...l })))
    await w.session.dispose()
  })
})

describe("a request while no turn of Grok's runs", () => {
  it("is answered as inside one: a background sub-agent's next command", async () => {
    const w = await opened()
    expect(await w.asks()).toEqual(ALLOWED)
    expect(w.turns()).toEqual([])
    await w.session.dispose()
  })

  it('stays refused, with its line, when it is a question', async () => {
    const w = await opened()
    await w.peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'q', questions: [{ question: 'Which?', options: [] }] })
    expect(w.events.filter((e) => e.type === 'notice' || e.type === 'question_request').map((e) => e.type)).toEqual(['notice'])
    await w.session.dispose()
  })
})
