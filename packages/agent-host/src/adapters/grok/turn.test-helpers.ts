import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../acp/fake-peer.test-helpers.js'
import { grokProfile } from './index.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

export const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
}
const text = (t: string) => ({ content: { type: 'text', text: t } })

export async function turn() {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' || method === '_x.ai/task/kill' || method === '_x.ai/subagent/cancel' ? { hold: true } : { result: {} }
  })
  const events: NormalizedEvent[] = []
  const profile = { ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true }, (e) => void events.push(e))
  const update = (id: string, sessionUpdate: string, more: object) => peer.update(id, { sessionUpdate, ...more })
  const tell = (sessionUpdate: string, more: object, sessionId = 'ses', method = '_x.ai/session_notification') => peer.write({ jsonrpc: '2.0', method, params: { sessionId, update: { sessionUpdate, ...more } } })
  session.send('go')
  await settle()
  return {
    peer,
    session,
    events,
    update,
    launch: (toolCallId: string, prompt: string, description = 'look around') =>
      update('ses', 'tool_call', { toolCallId, title: 'spawn_subagent', rawInput: { prompt, description }, _meta: { 'x.ai/tool': { kind: 'task', name: 'spawn_subagent', namespace: 'grok_build' } } }),
    result: (toolCallId: string, status = 'completed', kid = 'kid') => update('ses', 'tool_call_update', { toolCallId, status, content: [{ type: 'content', ...text(`Subagent started in background.\nsubagent_id: ${kid}\ndescription: x`) }] }),
    asked: (kid: string, prompt: string) => update(kid, 'user_message_chunk', text(prompt)),
    says: (kid: string, words: string) => update(kid, 'agent_message_chunk', text(words)),
    thinks: (kid: string, words: string) => update(kid, 'agent_thought_chunk', text(words)),
    runs: (kid: string, toolCallId: string) => update(kid, 'tool_call', { toolCallId, title: toolCallId, kind: 'execute', rawInput: { command: toolCallId } }),
    ran: (kid: string, toolCallId: string) => update(kid, 'tool_call_update', { toolCallId, status: 'completed', content: [{ type: 'content', ...text('out') }] }),
    ends: (kid: string, more: object = { status: 'completed', output: 'its report' }) => tell('subagent_finished', { subagent_id: kid, child_session_id: kid, ...more }),
    tell,
    over: async (stopReason = 'end_turn') => (await settle(), peer.release('session/prompt', { result: { stopReason } }), settle()),
    steps: async () => {
      await settle()
      return events.flatMap((e) => (e.type !== 'subagent_event' ? [] : [`${e.parentCallId} ${e.step.type === 'tool_call' ? `runs ${e.step.callId}` : e.step.type === 'tool_result' ? `${e.step.callId} ${e.step.ok ? 'ok' : 'failed'}` : `${e.step.type === 'message_delta' ? 'says' : 'thinks'} ${e.step.text}`}`]))
    },
    commands: (...tasks: object[]) => tell('background_tasks', { tasks: tasks.map((t) => ({ kind: 'bash', status: 'running', command: 'npm run dev', ...t })) }),
    rows: async () => {
      await settle()
      return events.flatMap((e) => (e.type === 'background_tasks' ? [e] : [])).at(-1)?.live.map((t) => `${t.kind} ${t.description}`) ?? []
    },
    ended: () => events.flatMap((e) => (e.type === 'background_tasks' ? (e.ended ?? []).map((t) => `${t.description} ${t.status}`) : [])),
    cards: () => events.flatMap((e) => (e.type === 'tool_result' ? [`${e.callId} ${e.ok ? 'ok' : 'failed'}: ${e.summary}`] : [])),
    turns: () => events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : [])),
  }
}
