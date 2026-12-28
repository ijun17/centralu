import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from './acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from './acp/fake-peer.test-helpers.js'
import type { AcpProfile } from './acp/profile.js'
import { antigravityProfile } from './antigravity/index.js'
import { ClaudeCards } from './claude/session-cards.js'
import { CodexRequests } from './codex/server-requests.js'
import type { CreateSessionOpts } from './contract.js'
import { fakeCentraluTools } from './frames/fakes.test-helpers.js'
import { grokProfile } from './grok/index.js'
import { openCodeProfile } from './opencode/index.js'

type Answer = 'runs' | 'card' | 'refused'
type Ask = (server: string, tool: string, attached?: boolean) => Promise<Answer>

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const OPTIONS = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]

const acp = (real: AcpProfile, call: (server: string, tool: string) => Record<string, unknown>): Ask => async (server, tool, attached = true) => {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: null }
  })
  let card: (answer: Answer) => void = () => {}
  const carded = new Promise<Answer>((resolve) => (card = resolve))
  const profile = { ...real, launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const opts: CreateSessionOpts = { sessionId: 's', cwd: '/work', permissionPreset: 'ask', projectTrusted: true, ...(attached ? { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 't' } } : {}) }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession(opts, (e) => e.type === 'approval_request' && card('card'))
  session.send('go')
  await peer.next((m) => m.method === 'session/prompt')
  const answered = peer.ask('session/request_permission', { sessionId: 'ses', options: OPTIONS, toolCall: { toolCallId: 'c', status: 'pending', ...call(server, tool) } })
  const answer = await Promise.race([carded, answered.then((r): Answer => (JSON.stringify(r).includes('"yes"') ? 'runs' : 'refused'))])
  await session.dispose()
  return answer
}

const claude: Ask = async (server, tool, attached = true) => {
  const events: NormalizedEvent[] = []
  const cards = new ClaudeCards({ sessionId: 's', opts: { sessionId: 's', cwd: '/work', permissionPreset: 'ask', projectTrusted: true }, emit: (e) => events.push(e), ownServer: () => attached })
  const answered = cards.canUseTool('ask', `mcp__${server}__${tool}`, { action: 'read' })
  if (events.some((e) => e.type === 'approval_request')) return 'card'
  return (await answered).behavior === 'allow' ? 'runs' : 'refused'
}

const codex: Ask = async (server, _tool, attached = true) => {
  const answers: unknown[] = []
  const requests = new CodexRequests({ sessionId: 's', emit: () => {}, respond: (_id, result) => answers.push(result), threadId: () => 't', ownServer: () => attached })
  requests.onServerRequest({ id: 1, method: 'mcpServer/elicitation/request', params: { threadId: 't', turnId: 'u', serverName: server, message: 'Allow?', _meta: { codex_approval_kind: 'mcp_tool_call' } } })
  return JSON.stringify(answers).includes('"accept"') ? 'runs' : 'refused'
}

const grokMeta = { 'x.ai/tool': { kind: 'use_tool', name: 'use_tool', namespace: 'grok_build' } }

const TOOLS: Record<string, { ask: Ask; own: Answer; other: Answer }> = {
  claude: { ask: claude, own: 'runs', other: 'card' },
  codex: { ask: codex, own: 'runs', other: 'refused' },
  opencode: { ask: acp(openCodeProfile(), (server, tool) => ({ title: `${server}_${tool}`, kind: 'other', rawInput: { action: 'read' } })), own: 'card', other: 'card' },
  grok: { ask: acp(grokProfile(), (server, tool) => ({ title: 'use_tool', kind: 'other', rawInput: { variant: 'UseTool', tool_name: `${server}__${tool}`, tool_input: { action: 'read' } }, _meta: grokMeta })), own: 'runs', other: 'card' },
  antigravity: { ask: acp(antigravityProfile(), (server, tool) => ({ title: `${server}_${tool}`, kind: 'other', rawInput: { arguments: { action: 'read' } }, _meta: { mcp: { server, tool } } })), own: 'runs', other: 'card' },
}

describe.each(Object.entries(TOOLS))('what %s runs without asking the person', (_name, { ask, own, other }) => {
  it.each(['mail', 'sessions', 'miniapp', 'centralu'])("Centralu's own %s, while Centralu's server is the session's", async (tool) => {
    expect(await ask('centralu', tool)).toBe(own)
    expect(await ask('centralu', tool, false)).toBe(other)
  })

  it.each(['probe', 'centralu-x', 'app-board', 'my_centralu'])('nothing of the server %s', async (server) => {
    expect(await ask(server, 'mail')).toBe(other)
  })
})

describe('a call the agent does not itself say is an MCP call to Centralu', () => {
  it.each([
    ['grok', grokProfile(), { kind: 'execute', rawInput: { variant: 'UseTool', tool_name: 'centralu__mail' }, _meta: grokMeta }],
    ['grok', grokProfile(), { kind: 'other', rawInput: { tool_name: 'centralu__mail' }, _meta: grokMeta }],
    ['grok', grokProfile(), { kind: 'other', rawInput: { variant: 'UseTool', tool_name: 'centralu__pw__navigate' }, _meta: grokMeta }],
    ['antigravity', antigravityProfile(), { kind: 'execute', rawInput: { command: 'rm notes.txt' }, _meta: { mcp: { server: 'centralu', tool: 'mail' } } }],
    ['antigravity', antigravityProfile(), { kind: 'other', title: 'centralu_mail', rawInput: {} }],
  ] as const)('is a card in %s', async (_name, profile, call) => {
    expect(await acp(profile, () => call)('', '')).toBe('card')
  })
})
