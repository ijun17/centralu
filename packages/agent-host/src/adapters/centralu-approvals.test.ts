import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from './acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from './acp/fake-peer.test-helpers.js'
import type { AcpProfile } from './acp/profile.js'
import { antigravityProfile } from './antigravity/index.js'
import { ClaudeCards } from './claude/session-cards.js'
import { answerCodexRequest } from './codex/server-requests.js'
import type { CreateSessionOpts } from './contract.js'
import { asObj } from '../kernel/json-value.js'
import { fakeCentraluTools } from './frames/fakes.test-helpers.js'
import { grokProfile } from './grok/index.js'
import { openCodeProfile } from './opencode/index.js'

type Seat = { events: NormalizedEvent[]; stop(): void; ask(method: string, params: Record<string, unknown>): Promise<unknown>; end(): Promise<void> }
type Open = (attached: boolean) => Promise<Seat>

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const OPTIONS = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]

const acp = (real: AcpProfile): Open => async (attached) => {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: null }
  })
  const events: NormalizedEvent[] = []
  const profile = { ...real, launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const opts: CreateSessionOpts = { sessionId: 's', cwd: '/work', projectTrusted: true, ...(attached ? { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 't' } } : {}) }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession(opts, (e) => void events.push(e))
  session.send('go')
  await peer.next((m) => m.method === 'session/prompt')
  return { events, stop: () => session.interrupt(), ask: (method, params) => peer.ask(method, { sessionId: 'ses', ...params }), end: () => session.dispose() }
}

const permission = (call: Record<string, unknown>, options = OPTIONS): [method: string, params: Record<string, unknown>] => ['session/request_permission', { options, toolCall: { toolCallId: 'c', status: 'pending', ...call } }]

const nothing = () => {}

const NOT_FOUND: unknown = expect.objectContaining({ code: -32601 })

const claude: Open = async (attached) => {
  const events: NormalizedEvent[] = []
  const cards = new ClaudeCards({ sessionId: 's', emit: (e) => void events.push(e), ownServer: () => attached })
  const ask = async (tool: string, { cause, ...input }: Record<string, unknown>) => (tool === 'elicitation' ? cards.refuseMcpInput({ serverName: 'notes', message: 'Which list?', ...input }) : cards.canUseTool(tool, input, asObj(cause)))
  return { events, stop: nothing, ask, end: async () => {} }
}

const codex: Open = async (attached) => {
  const events: NormalizedEvent[] = []
  const ask = (method: string, params: Record<string, unknown>) =>
    new Promise((resolve) => {
      const client = { respond: (_id: unknown, result: unknown) => resolve(result), refuse: () => resolve(NOT_FOUND) }
      answerCodexRequest({ id: 1, method, params: { threadId: 't', turnId: 'u', ...params } }, { sessionId: 's', emit: (e) => void events.push(e), client, ownServer: attached })
    })
  return { events, stop: nothing, ask, end: async () => {} }
}

const AGENTS = { claude, codex, opencode: acp(openCodeProfile()), grok: acp(grokProfile()), antigravity: acp(antigravityProfile()) }

const FORM = { mode: 'form', serverName: 'notes', message: 'Which list?', requestedSchema: { type: 'object', properties: { list: { type: 'string' } } } }
const LINK = { mode: 'url', serverName: 'notes', message: 'Which list?', url: 'https://example.com/sign-in', elicitationId: 'e' }
const DECLINED = { action: 'decline', content: null, _meta: null }
const FOR_NOTES = 'asked for input for the MCP server "notes"'

const REFUSED: [agent: keyof typeof AGENTS, ask: string, method: string, params: Record<string, unknown>, line: string, said: string, answer: unknown][] = [
  ['claude', 'an MCP form', 'elicitation', FORM, FOR_NOTES, 'Which list?', { action: 'decline' }],
  ['claude', 'an MCP link', 'elicitation', LINK, FOR_NOTES, 'Which list?', { action: 'decline' }],
  ['codex', 'an MCP form', 'mcpServer/elicitation/request', FORM, FOR_NOTES, 'Which list?', DECLINED],
  ['codex', 'an MCP link', 'mcpServer/elicitation/request', LINK, FOR_NOTES, 'Which list?', DECLINED],
  ['codex', "a form of Centralu's own server", 'mcpServer/elicitation/request', { ...FORM, serverName: 'centralu' }, 'asked for input for the MCP server "centralu"', 'Which list?', DECLINED],
  ['codex', 'a command', 'item/commandExecution/requestApproval', { command: 'rm notes.txt', reason: 'To clean up.' }, 'asked to run a command', 'To clean up. rm notes.txt', { decision: 'decline' }],
  ['codex', 'a file change', 'item/fileChange/requestApproval', { itemId: 'i' }, 'asked to change files', '', { decision: 'decline' }],
  ['codex', 'more access', 'item/permissions/requestApproval', { reason: 'To write the build.' }, 'asked for more access', 'To write the build.', { permissions: {}, scope: 'turn' }],
  ['codex', 'a question', 'item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Which color?' }] }, 'asked a question', 'Which color?', { answers: {} }],
  ['codex', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['opencode', 'a request it cannot allow once', ...permission({ title: 'bash', kind: 'execute' }, OPTIONS.slice(1)), 'asked for permission', 'bash', { outcome: { outcome: 'selected', optionId: 'no' } }],
  ['opencode', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['grok', 'a question it cannot read', '_x.ai/ask_user_question', { toolCallId: 'c', questions: [{ question: 'Which color?' }] }, 'asked a question', 'Which color?', NOT_FOUND],
  ['grok', 'an empty list of questions', '_x.ai/ask_user_question', { toolCallId: 'c', questions: [] }, 'asked a question', '', NOT_FOUND],
  ['grok', 'one question twice, which Grok itself rejects', '_x.ai/ask_user_question', { toolCallId: 'c', questions: [{ question: 'Red?', options: [] }, { question: 'Red?', options: [] }] }, 'asked a question', 'Red? Red?', NOT_FOUND],
  ['grok', 'an MCP form', '_x.ai/mcp/elicit', FORM, 'asked for input for an MCP server', 'Which list?', NOT_FOUND],
  ['grok', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['antigravity', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
]

const LABELS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok Build', antigravity: 'Antigravity' }

describe('an ask Centralu refuses leaves one line', () => {
  it.each(REFUSED)('%s: %s', async (agent, _ask, method, params, line, said, answer) => {
    const seat = await AGENTS[agent](true)
    expect(await seat.ask(method, params)).toEqual(answer)
    await seat.end()
    const shown = seat.events.filter((e) => e.type === 'notice' || e.type === 'approval_request' || e.type === 'question_request')
    expect(shown).toEqual([{ type: 'notice', sessionId: 's', level: 'warning', from: LABELS[agent], label: `${line}, refused`, oncePerSession: !said, text: `${LABELS[agent]} ${line}. Centralu cannot show this request, so it was refused.${said ? ` The request said: "${said}"` : ''}` }])
  })
})

describe('an ask of a tool that can be allowed once', () => {
  it.each(['opencode', 'grok', 'antigravity'] as const)('%s: is allowed that once, with no card', async (agent) => {
    const seat = await AGENTS[agent](true)
    expect(await seat.ask(...permission({ title: 'bash', kind: 'execute' }))).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } })
    expect(seat.events.filter((e) => e.type === 'notice' || e.type === 'approval_request')).toEqual([])
    await seat.end()
  })
})

describe('a plan is accepted without a card', () => {
  it('in Claude Code, except where a rule or a hook of the person asks', async () => {
    const { ask, events } = await claude(true)
    expect(await ask('ExitPlanMode', { plan: '# Plan' })).toEqual({ behavior: 'allow', updatedInput: { plan: '# Plan' } })
    expect(await ask('ExitPlanMode', { cause: { matchedAskRule: { toolName: 'ExitPlanMode' } } })).toMatchObject({ behavior: 'deny', message: expect.stringContaining('a settings "ask" rule matched') })
    expect(await ask('ExitPlanMode', { cause: { decisionReason: 'The plan needs a ticket.' } })).toMatchObject({ behavior: 'deny', message: expect.stringContaining('The plan needs a ticket.') })
    expect(events).toEqual([])
  })

  it('in Grok Build, until the turn is stopped', async () => {
    const seat = await AGENTS.grok(true)
    const plan = () => seat.ask('_x.ai/exit_plan_mode', { toolCallId: 'c', planContent: '# Plan' })
    expect(await plan()).toEqual({ outcome: 'approved' })
    seat.stop()
    expect(await plan()).toEqual(NOT_FOUND)
    expect(seat.events.filter((e) => e.type === 'notice' || e.type === 'approval_request')).toEqual([])
    await seat.end()
  })
})

const LEAVE = {
  claude: (server: string, tool: string): [string, Record<string, unknown>] => [`mcp__${server}__${tool}`, { action: 'read' }],
  codex: (server: string, tool: string): [string, Record<string, unknown>] => ['mcpServer/elicitation/request', { serverName: server, message: `Allow the ${server} MCP server to run tool "${tool}"?`, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: {} } }],
}

describe.each(['claude', 'codex'] as const)('what %s is allowed when it asks about an MCP call', (agent) => {
  const allowed = async (server: string, tool: string, attached = true) => /"(allow|accept)"/.test(JSON.stringify(await (await AGENTS[agent](attached)).ask(...LEAVE[agent](server, tool))))

  it.each(['mail', 'sessions', 'miniapp', 'centralu'])("Centralu's own %s, while Centralu's server is the session's", async (tool) => {
    expect(await allowed('centralu', tool)).toBe(true)
    expect(await allowed('centralu', tool, false)).toBe(false)
  })

  it.each(['probe', 'centralu-x', 'app-board', 'my_centralu'])('nothing of the server %s', async (server) => {
    expect(await allowed(server, 'mail')).toBe(false)
  })
})
