import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { CUT, END, callsIn, callsOf } from './calls-over.test-helpers.js'
import { acpAdapter, claudeSdk, standing, tellsTo, tools } from './message-fate.test-helpers.js'

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { NO_GIT } = await import('../adapters/codex/no-git.test-helpers.js')
const { grokProfile } = await import('../adapters/grok/index.js')
const { antigravityProfile } = await import('../adapters/antigravity/index.js')
const { openCodeProfile } = await import('../adapters/opencode/index.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')

const TOOLS = ['claude', 'codex', 'grok', 'antigravity', 'opencode'] as const
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
}

let place: ReturnType<typeof temporaryFolder>
beforeEach(() => {
  place = temporaryFolder('cc-calls-over-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  place.remove()
})

const adapters = () =>
  new Map<ToolName, AgentAdapter>(
    [new ClaudeAdapter(CLAUDE_CLI), new CodexAdapter({ git: NO_GIT }), ...[grokProfile(), antigravityProfile(), openCodeProfile()].map(acpAdapter)].map((a) => [a.tool, standing(a)]),
  )

async function world(tool: ToolName) {
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const store = new Store()
  const heard: NormalizedEvent[] = []
  const start = () => testHost(store, adapters(), (e) => void heard.push(e))
  const host = start()
  const project = await trustedProject(host, place.path)
  const { id } = await host.starts.createSession({ projectId: project.id, cwd: place.path, tool })
  const tells = async (what: () => unknown) => {
    await what()
    await settle()
  }
  await tells(() => {})
  await tells(() => host.inputs.send(id, 'go', undefined, { fromPerson: true }))
  await tells(() => tools.get(id)!.take())
  await tells(() => tools.get(id)!.calls('c1'))
  expect(callsIn(store.messages.loadMessages(id))).toEqual(['c1 runs'])
  return { id, host, start, tells, heard, calls: () => callsIn(store.messages.loadMessages(id)), cli: () => tools.get(id)! }
}

describe.each(TOOLS)('a command of %s that never gets its result (#3426)', (tool) => {
  it('is over once its process died, and is said to the window before the crash is', async () => {
    const w = await world(tool)
    await w.tells(() => w.cli().crash())
    expect(w.calls()).toEqual(['c1 runs', `c1 ${CUT}`])
    expect(callsOf(w.heard)).toEqual(['c1 runs', `c1 ${CUT}`, END])
    await w.host.tenure.disposeAll()
  })

  it('is over once its process is closed', async () => {
    const w = await world(tool)
    await w.tells(() => w.host.processes.restartSession(w.id))
    expect(w.calls().filter((c) => c.startsWith('c1'))).toEqual(['c1 runs', `c1 ${CUT}`])
    await w.host.tenure.disposeAll()
  })

  it('is over as its session opens again after the host was killed', async () => {
    const w = await world(tool)
    const next = w.start()
    expect(w.calls()).toEqual(['c1 runs'])
    await next.processes.resumeSession(w.id)
    expect(w.calls()).toEqual(['c1 runs', `c1 ${CUT}`])
    await next.tenure.disposeAll()
  })

  it(tool === 'codex' ? 'runs on after a Stop, while Codex keeps it, and is over with the process' : 'is over once a Stop ended its turn', async () => {
    const w = await world(tool)
    await w.tells(() => w.host.inputs.interrupt(w.id))
    expect(w.host.table.meta.get(w.id)!.state).toBe('waiting_input')
    const over = ['c1 runs', `c1 ${CUT}`]
    if (tool === 'codex') {
      expect(w.host.table.meta.get(w.id)!.backgroundTasks).toMatchObject([{ parentCallId: 'c1', status: 'running' }])
      expect(w.calls().filter((c) => c.startsWith('c1'))).toEqual(['c1 runs'])
      await w.tells(() => w.cli().crash())
    }
    expect(w.calls().filter((c) => c.startsWith('c1'))).toEqual(over)
    await w.host.tenure.disposeAll()
  })
})

it('a call of Codex that is no command is over with its turn, beside a command that runs on (#3426)', async () => {
  const w = await world('codex')
  await w.tells(() => w.cli().calls('c2', false))
  await w.tells(() => w.cli().end())
  expect(callsOf(w.heard)).toEqual(['c1 runs', 'c2 runs', `c2 ${CUT}`, END])
  await w.host.tenure.disposeAll()
})
