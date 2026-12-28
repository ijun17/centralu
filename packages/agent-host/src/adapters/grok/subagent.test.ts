import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../acp/fake-peer.test-helpers.js'
import { grokProfile } from './index.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
}
const text = (t: string) => ({ content: { type: 'text', text: t } })

async function turn() {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: {} }
  })
  const events: NormalizedEvent[] = []
  const profile = { ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true }, (e) => void events.push(e))
  const update = (id: string, sessionUpdate: string, more: object) => peer.update(id, { sessionUpdate, ...more })
  session.send('go')
  await settle()
  return {
    peer,
    session,
    events,
    update,
    launch: (toolCallId: string, prompt: string, description = 'look around') =>
      update('ses', 'tool_call', { toolCallId, title: 'spawn_subagent', rawInput: { prompt, description }, _meta: { 'x.ai/tool': { kind: 'task', name: 'spawn_subagent', namespace: 'grok_build' } } }),
    result: (toolCallId: string, status = 'completed') => update('ses', 'tool_call_update', { toolCallId, status, content: [{ type: 'content', ...text('the answer') }] }),
    asked: (kid: string, prompt: string) => update(kid, 'user_message_chunk', text(prompt)),
    says: (kid: string, words: string) => update(kid, 'agent_message_chunk', text(words)),
    thinks: (kid: string, words: string) => update(kid, 'agent_thought_chunk', text(words)),
    runs: (kid: string, toolCallId: string) => update(kid, 'tool_call', { toolCallId, title: toolCallId, kind: 'execute', rawInput: { command: toolCallId } }),
    ran: (kid: string, toolCallId: string) => update(kid, 'tool_call_update', { toolCallId, status: 'completed', content: [{ type: 'content', ...text('out') }] }),
    ends: (kid: string) => peer.write({ jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: kid, update: { sessionUpdate: 'turn_completed', prompt_id: `p-${kid}`, stop_reason: 'end_turn' } } }),
    over: async (stopReason = 'end_turn') => (await settle(), peer.release('session/prompt', { result: { stopReason } }), settle()),
    steps: async () => {
      await settle()
      return events.flatMap((e) => (e.type !== 'subagent_event' ? [] : [`${e.parentCallId} ${e.step.type === 'tool_call' ? `runs ${e.step.callId}` : e.step.type === 'tool_result' ? `${e.step.callId} ${e.step.ok ? 'ok' : 'failed'}` : `${e.step.type === 'message_delta' ? 'says' : 'thinks'} ${e.step.text}`}`]))
    },
    turns: () => events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : [])),
  }
}

describe("a Grok sub-agent's steps", () => {
  it('stand under the call whose prompt the sub-agent was given, whatever order the two start in', async () => {
    const t = await turn()
    t.launch('one', 'read a')
    t.launch('two', 'read b')
    t.asked('kid-b', 'read b')
    t.asked('kid-a', 'read a')
    t.runs('kid-a', 'cat a')
    t.runs('kid-b', 'cat b')
    t.ran('kid-b', 'cat b')
    t.ran('kid-a', 'cat a')
    expect(await t.steps()).toEqual(['one runs cat a', 'two runs cat b', 'two cat b ok', 'one cat a ok'])
    expect(t.events.flatMap((e) => (e.type === 'tool_output_delta' ? [`${e.callId} ${e.text}`] : []))).toEqual(['one Bash: cat a\n', 'two Bash: cat b\n'])
  })

  it('share one call between no two sub-agents with the same prompt', async () => {
    const t = await turn()
    t.launch('one', 'same')
    t.launch('two', 'same')
    t.asked('kid-a', 'same')
    t.asked('kid-b', 'same')
    t.runs('kid-a', 'a')
    t.runs('kid-b', 'b')
    expect((await t.steps()).map((s) => s.split(' ')[0]).sort()).toEqual(['one', 'two'])
  })

  it('go to the newest call when the same prompt is given again, and never to one that failed', async () => {
    const t = await turn()
    t.launch('first', 'again')
    t.asked('kid-a', 'again')
    t.ends('kid-a')
    t.result('first')
    t.launch('never started', 'again')
    t.launch('second', 'again')
    t.launch('refused', 'again')
    t.result('refused', 'failed')
    t.asked('kid-b', 'again')
    t.runs('kid-b', 'ls')
    expect(await t.steps()).toEqual(['second runs ls'])
  })

  it('are not shown when no call has that prompt', async () => {
    const t = await turn()
    t.launch('one', 'read a')
    t.asked('kid', 'read a, please')
    t.says('kid', 'read a')
    t.runs('kid', 'ls')
    t.ends('kid')
    expect(await t.steps()).toEqual([])
    t.asked('late', 'read a')
    t.runs('late', 'ls')
    expect(await t.steps()).toEqual(['one runs ls'])
  })

  it('hold each text and thought whole, in its place between the calls', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.asked('kid', 'p')
    for (const w of ['let ', 'me ', 'see']) t.thinks('kid', w)
    for (const w of ['I ', 'look']) t.says('kid', w)
    t.runs('kid', 'ls')
    t.ran('kid', 'ls')
    for (const w of ['all ', 'done']) t.says('kid', w)
    expect(await t.steps()).toEqual(['one thinks let me see', 'one says I look', 'one runs ls', 'one ls ok'])
    t.ends('kid')
    expect((await t.steps()).at(-1)).toBe('one says all done')
  })

  it('end with a Stop: what it was saying is kept and its open call is closed', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.asked('kid', 'p')
    t.runs('kid', 'sleep')
    t.says('kid', 'half a sen')
    await settle()
    t.session.interrupt()
    await t.over('cancelled')
    t.ends('kid')
    expect(await t.steps()).toEqual(['one runs sleep', 'one says half a sen', 'one sleep failed'])
    t.runs('kid', 'more')
    expect(await t.steps()).toHaveLength(3)
  })

  it('go on under their call after the turn and through the next one, without a turn of their own', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.result('one')
    t.asked('kid', 'p')
    await t.over()
    t.runs('kid', 'a')
    await settle()
    t.session.send('next')
    await settle()
    t.ran('kid', 'a')
    await t.over()
    t.says('kid', 'done')
    t.ends('kid')
    expect(await t.steps()).toEqual(['one runs a', 'one a ok', 'one says done'])
    expect(t.turns()).toEqual(['working', 'end', 'working', 'end'])
  })

  it('find their call though the sub-agent starts only after the turn, as one in a worktree does', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.result('one')
    await t.over()
    t.asked('kid', 'p')
    t.runs('kid', 'a')
    expect(await t.steps()).toEqual(['one runs a'])
  })

  it('leave a call to its own sub-agent once that has ended', async () => {
    const t = await turn()
    t.launch('one', 'same')
    t.launch('two', 'same')
    t.asked('kid-a', 'same')
    t.runs('kid-a', 'a')
    t.ends('kid-a')
    t.asked('kid-b', 'same')
    t.runs('kid-b', 'b')
    expect((await t.steps()).filter((s) => s.includes('runs')).map((s) => s.split(' ')[0]).sort()).toEqual(['one', 'two'])
  })

  it('count the files it edits, and leave its title and plan out', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.asked('kid', 'p')
    t.update('kid', 'session_info_update', { title: 'Its own title' })
    t.update('kid', 'plan', { entries: [{ content: 'x', status: 'pending' }] })
    t.update('kid', 'tool_call', { toolCallId: 'e', title: 'edit', kind: 'edit', rawInput: { file_path: '/work/a.txt' }, locations: [{ path: '/work/a.txt' }] })
    t.ran('kid', 'e')
    expect(await t.steps()).toEqual(['one runs e', 'one e ok'])
    expect(t.events.flatMap((e) => (e.type === 'files_touched' ? e.paths : []))).toEqual(['/work/a.txt'])
    expect(t.events.filter((e) => e.type === 'session_title' || e.type === 'plan_update')).toEqual([])
  })

  it('run after a permission request, which carries the conversation and is allowed as before', async () => {
    const t = await turn()
    t.launch('one', 'p')
    t.asked('kid', 'p')
    t.runs('kid', 'ls')
    await settle()
    const toolCall = { toolCallId: 'ls', kind: 'execute', title: 'ls', rawInput: { command: 'ls' }, _meta: { 'x.ai/requestingSessionId': 'kid' } }
    expect(await t.peer.ask('session/request_permission', { sessionId: 'ses', toolCall, options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }] })).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } })
    t.ran('kid', 'ls')
    expect(await t.steps()).toEqual(['one runs ls', 'one ls ok'])
  })
})

describe('the call that starts a Grok sub-agent', () => {
  it('reads Agent and what the sub-agent is for', async () => {
    const t = await turn()
    t.launch('one', 'p', 'Find the bug')
    await settle()
    expect(t.events.flatMap((e) => (e.type === 'tool_call' ? [e.summary] : []))).toEqual([{ tool: 'Agent', title: 'Find the bug', paths: [] }])
  })
})
