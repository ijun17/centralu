import { expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { quietFor } from '../../../../tooling/test-timing.js'
import { acpAdapter, claudeSdk, standing, tellsTo, tools, type StandInTool } from './message-fate.test-helpers.js'

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { NO_GIT } = await import('../adapters/codex/no-git.test-helpers.js')
const { grokProfile } = await import('../adapters/grok/index.js')
const { antigravityProfile } = await import('../adapters/antigravity/index.js')
const { openCodeProfile } = await import('../adapters/opencode/index.js')

const ADAPTERS = {
  claude: () => new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }),
  codex: () => new CodexAdapter({ git: NO_GIT }),
  grok: () => acpAdapter(grokProfile()),
  antigravity: () => acpAdapter(antigravityProfile()),
  opencode: () => acpAdapter(openCodeProfile()),
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
  await quietFor(2)
}
const ENDS = {
  end: (t: StandInTool) => t.end(),
  fail: (t: StandInTool) => t.fails(),
  limit: (t: StandInTool) => t.limits(),
  dies: (t: StandInTool) => t.crash(),
}

type How = keyof typeof ENDS | 'stop' | 'close' | 'message'

tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })

async function card(tool: keyof typeof ADAPTERS, how: How, agent: boolean): Promise<string> {
  const heard: NormalizedEvent[] = []
  const id = `${tool}-${how}-${agent}`
  const session = await standing(ADAPTERS[tool]()).createSession({ sessionId: id, cwd: '/', permissionPreset: 'ask' }, (e) => void heard.push(e))
  const tells = async (what: () => unknown) => {
    await what()
    await settle()
  }
  await tells(() => session.send('go'))
  await tells(() => tools.get(id)!.take())
  await tells(() => tools.get(id)!.asks(agent))
  expect(heard.filter((e) => e.type === 'approval_request')).toHaveLength(1)
  const from = heard.length
  if (how === 'stop') await tells(() => session.interrupt())
  else if (how === 'close') await tells(() => session.dispose())
  else if (how === 'message') await tells(() => session.send('and this', { origin: { kind: 'human' } }))
  else await tells(() => ENDS[how](tools.get(id)!))
  const closed = heard.slice(from).findIndex((e) => e.type === 'approval_resolved')
  const over = heard.slice(from).findIndex((e) => e.type === 'turn_complete' || e.type === 'error')
  await session.dispose()
  expect(over < 0 || closed < over, 'a card withdrawn after its turn is over').toBe(true)
  return closed < 0 ? 'stays' : 'withdrawn'
}

const HOWS = ['end', 'fail', 'limit', 'message', 'stop', 'dies', 'close'] as const
const WITHDRAWN = { end: 'withdrawn', fail: 'withdrawn', limit: 'withdrawn', message: 'stays', stop: 'withdrawn', dies: 'withdrawn', close: 'withdrawn' }
const LEFT_TO_THE_HOST = { dies: 'stays' }

const TABLE = [
  ['claude', 'its turn', { ...WITHDRAWN, ...LEFT_TO_THE_HOST }],
  ['claude', 'a background agent', { ...WITHDRAWN, ...LEFT_TO_THE_HOST, end: 'stays', fail: 'stays', limit: 'stays' }],
  ['codex', 'its turn', { ...WITHDRAWN, ...LEFT_TO_THE_HOST }],
  ['codex', 'a background agent', { ...WITHDRAWN, ...LEFT_TO_THE_HOST, end: 'stays', fail: 'stays', limit: 'stays', stop: 'stays' }],
  ['grok', 'its turn', WITHDRAWN],
  ['antigravity', 'its turn', { ...WITHDRAWN, message: 'withdrawn' }],
  ['opencode', 'its turn', WITHDRAWN],
] as const

it('what ends a card of the turn and of a background agent, for every tool (#3340)', async () => {
  const found = await Promise.all(TABLE.map(async ([tool, whose]) => [tool, whose, Object.fromEntries(await Promise.all(HOWS.map(async (how) => [how, await card(tool, how, whose !== 'its turn')])))]))
  expect(found).toEqual(TABLE)
})

it('a turn the tool starts by itself is said also while a card stands (#3328)', async () => {
  const heard: NormalizedEvent[] = []
  const session = await standing(ADAPTERS.claude()).createSession({ sessionId: 'starts', cwd: '/', permissionPreset: 'ask' }, (e) => void heard.push(e))
  session.send('go')
  for (const what of ['take', 'end', 'asks', 'starts'] as const) {
    heard.length = 0
    await settle()
    tools.get('starts')![what](true)
    await settle()
  }
  expect(heard).toContainEqual(expect.objectContaining({ type: 'state_change', state: 'working' }))
  await session.dispose()
})
