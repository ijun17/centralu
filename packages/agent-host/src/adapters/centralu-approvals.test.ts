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
type Preset = CreateSessionOpts['permissionPreset']
type Seat = { events: NormalizedEvent[]; stop(): void; ask(method: string, params: Record<string, unknown>): Promise<unknown>; seen: Promise<unknown>; end(): Promise<void> }
type Open = (preset: Preset, attached: boolean) => Promise<Seat>
type Leave = (server: string, tool: string, input: Record<string, unknown>) => [method: string, params: Record<string, unknown>]
type Agent = { open: Open; leave: Leave }

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const OPTIONS = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]

function watched(): { events: NormalizedEvent[]; emit(e: NormalizedEvent): void; seen: Promise<unknown> } {
  const events: NormalizedEvent[] = []
  let card: () => void = () => {}
  const seen = new Promise<void>((resolve) => (card = resolve))
  return { events, seen, emit: (e) => void (events.push(e), e.type === 'approval_request' && card()) }
}

const acp = (real: AcpProfile): Open => async (preset, attached) => {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: null }
  })
  const { events, emit, seen } = watched()
  const profile = { ...real, launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const opts: CreateSessionOpts = { sessionId: 's', cwd: '/work', permissionPreset: preset, projectTrusted: true, ...(attached ? { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 't' } } : {}) }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession(opts, emit)
  session.send('go')
  await peer.next((m) => m.method === 'session/prompt')
  return { events, seen, stop: () => session.interrupt(), ask: (method, params) => peer.ask(method, { sessionId: 'ses', ...params }), end: () => session.dispose() }
}

const permission = (call: Record<string, unknown>): ReturnType<Leave> => ['session/request_permission', { options: OPTIONS, toolCall: { toolCallId: 'c', status: 'pending', ...call } }]

const nothing = () => {}

const NOT_FOUND: unknown = expect.objectContaining({ code: -32601 })

const claude: Open = async (preset, attached) => {
  const { events, emit, seen } = watched()
  const cards = new ClaudeCards({ sessionId: 's', opts: { sessionId: 's', cwd: '/work', permissionPreset: preset, projectTrusted: true }, emit, ownServer: () => attached })
  const ask = async (tool: string, input: Record<string, unknown>) => (tool === 'elicitation' ? cards.refuseMcpInput({ serverName: 'notes', message: 'Which list?', ...input }) : cards.canUseTool(preset, tool, input))
  return { events, seen, stop: nothing, ask, end: async () => {} }
}

const codex: Open = async (_preset, attached) => {
  const { events, emit, seen } = watched()
  let answer: (sent: unknown) => void = () => {}
  const requests = new CodexRequests({ sessionId: 's', emit, respond: (_id, result) => answer(result), refuse: () => answer(NOT_FOUND), threadId: () => 't', ownServer: () => attached })
  const ask = (method: string, params: Record<string, unknown>) =>
    new Promise((resolve) => {
      answer = resolve
      requests.onServerRequest({ id: 1, method, params: { threadId: 't', turnId: 'u', ...params } })
    })
  return { events, seen, stop: nothing, ask, end: async () => {} }
}

async function answerTo({ open, leave }: Agent, server: string, tool: string, attached = true): Promise<Answer> {
  const seat = await open('ask', attached)
  const answered = seat.ask(...leave(server, tool, { action: 'read' })).then((r): Answer => (/"(yes|allow|accept)"/.test(JSON.stringify(r)) ? 'runs' : 'refused'))
  const answer = await Promise.race([seat.seen.then((): Answer => 'card'), answered])
  await seat.end()
  return answer
}

const grokMeta = { 'x.ai/tool': { kind: 'use_tool', name: 'use_tool', namespace: 'grok_build' } }

const AGENTS = {
  claude: { open: claude, leave: (server, tool, input) => [`mcp__${server}__${tool}`, input], own: 'runs', other: 'card' },
  codex: { open: codex, leave: (server, tool, input) => ['mcpServer/elicitation/request', { serverName: server, message: `Allow the ${server} MCP server to run tool "${tool}"?`, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: input } }], own: 'runs', other: 'refused' },
  opencode: { open: acp(openCodeProfile()), leave: (server, tool, input) => permission({ title: `${server}_${tool}`, kind: 'other', rawInput: input }), own: 'card', other: 'card' },
  grok: { open: acp(grokProfile()), leave: (server, tool, input) => permission({ title: 'use_tool', kind: 'other', rawInput: { variant: 'UseTool', tool_name: `${server}__${tool}`, tool_input: input }, _meta: grokMeta }), own: 'runs', other: 'card' },
  antigravity: { open: acp(antigravityProfile()), leave: (server, tool, input) => permission({ title: `${server}_${tool}`, kind: 'other', rawInput: { arguments: input }, _meta: { mcp: { server, tool } } }), own: 'runs', other: 'card' },
} satisfies Record<string, Agent & { own: Answer; other: Answer }>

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
  ['codex', 'more access', 'item/permissions/requestApproval', { reason: 'To write the build.' }, 'asked for more access', 'To write the build.', { permissions: {}, scope: 'turn' }],
  ['codex', 'a question', 'item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Which color?' }] }, 'asked a question', 'Which color?', { answers: {} }],
  ['codex', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['opencode', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['grok', 'a question', '_x.ai/ask_user_question', { toolCallId: 'c', questions: [{ question: 'Which color?' }] }, 'asked a question', 'Which color?', NOT_FOUND],
  ['grok', 'an MCP form', '_x.ai/mcp/elicit', FORM, 'asked for input for an MCP server', 'Which list?', NOT_FOUND],
  ['grok', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
  ['antigravity', 'an unknown request', 'invented/ask', {}, 'sent invented/ask', '', NOT_FOUND],
]

const LABELS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok Build', antigravity: 'Antigravity' }

describe.each(['ask', 'auto'] as const)('an ask Centralu refuses leaves one line, with the %s preset', (preset) => {
  it.each(REFUSED)('%s: %s', async (agent, _ask, method, params, line, said, answer) => {
    const seat = await AGENTS[agent].open(preset, true)
    expect(await seat.ask(method, params)).toEqual(answer)
    await seat.end()
    const shown = seat.events.filter((e) => e.type === 'notice' || e.type === 'approval_request' || e.type === 'question_request')
    expect(shown).toEqual([{ type: 'notice', sessionId: 's', level: 'warning', from: LABELS[agent], label: `${line}, refused`, oncePerSession: !said, text: `${LABELS[agent]} ${line}. Centralu cannot show this request, so it was refused.${said ? ` The request said: "${said}"` : ''}` }])
  })
})

describe.each(['ask', 'auto'] as const)('a plan is accepted without a card, with the %s preset', (preset) => {
  it('in Claude Code', async () => {
    const { ask, events } = await claude(preset, true)
    expect(await ask('ExitPlanMode', { plan: '# Plan' })).toEqual({ behavior: 'allow', updatedInput: { plan: '# Plan' } })
    expect(events).toEqual([])
  })

  it('in Grok Build, until the turn is stopped', async () => {
    const seat = await acp(grokProfile())(preset, true)
    const plan = () => seat.ask('_x.ai/exit_plan_mode', { toolCallId: 'c', planContent: '# Plan' })
    expect(await plan()).toEqual({ outcome: 'approved' })
    seat.stop()
    expect(await plan()).toEqual(NOT_FOUND)
    expect(seat.events.filter((e) => e.type === 'notice' || e.type === 'approval_request')).toEqual([])
    await seat.end()
  })
})

describe('a plan in Claude Code with the auto preset', () => {
  it('is accepted, except where a rule or a hook of the person asks', async () => {
    const cards = new ClaudeCards({ sessionId: 's', opts: { sessionId: 's', cwd: '/work', permissionPreset: 'auto', projectTrusted: true }, emit: nothing, ownServer: () => true })
    const answer = async (cause: { matchedAskRule?: unknown; decisionReason?: string }) => (await cards.canUseTool('auto', 'ExitPlanMode', { plan: '# Plan' }, cause)).behavior
    expect(await answer({})).toBe('allow')
    expect(await answer({ matchedAskRule: { toolName: 'ExitPlanMode' } })).toBe('deny')
    expect(await answer({ decisionReason: 'The plan needs a ticket.' })).toBe('deny')
  })
})

describe.each(Object.entries(AGENTS))('what %s runs without asking the person', (_name, { own, other, ...agent }) => {
  const ask = (server: string, tool: string, attached = true) => answerTo(agent, server, tool, attached)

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
    expect(await answerTo({ open: acp(profile), leave: () => permission(call) }, '', '')).toBe('card')
  })
})
