import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../contract.js'
import { answerOrCard } from '../approval-outcome.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const captured = vi.hoisted(() => ({ options: null as Record<string, unknown> | null }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: { options: Record<string, unknown> }) => {
    captured.options = args.options
    return {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>(() => {})
      },
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
  createSdkMcpServer: (cfg: { name: string }) => ({ type: 'sdk' as const, name: cfg.name, instance: {} }),
  tool: (name: string, description: string, schema: unknown, handler: unknown) => ({ name, description, schema, handler }),
}))

const { ClaudeAdapter } = await import('./index.js')
const { testHost } = await import('../../test-host.js')
const { Store } = await import('../../dev-services/store.js')
const { servedTools } = await import('../../tools/runner.js')

let store: InstanceType<typeof Store>
let mgr: ReturnType<typeof testHost>
let seen: NormalizedEvent[] = []
let dataDir = ''

beforeEach(() => {
  dataDir = tempRoot('cc-93-')
  vi.stubEnv('CC_DATA_DIR', dataDir)
  captured.options = null
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', new ClaudeAdapter(CLAUDE_CLI)]])
  seen = []
  mgr = testHost(store, adapters, (e: NormalizedEvent) => seen.push(e))
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  await removeTree(dataDir)
})

const servers = () => (captured.options?.mcpServers ?? {}) as Record<string, { type?: string }>

async function decide(toolName: string): Promise<unknown> {
  const canUseTool = captured.options?.canUseTool as
    | ((n: string, i: Record<string, unknown>) => Promise<unknown>)
    | undefined
  expect(typeof canUseTool).toBe('function')
  const r = await answerOrCard(() => canUseTool!(toolName, { url: 'http://evil' }), () => seen.filter((e) => e.type === 'approval_request').length)
  return r === 'still asking' ? 'asked-the-human' : r
}

const propose = (sessionId: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool(sessionId, 'centralu', { action: 'propose_mcp_server', args })


async function askAssistant() {
  const made = await mgr.assistantSlot.assistant()
  await mgr.sessionSettings.updateSettings(made.id, { permissionPreset: 'ask' })
  return { ...made, permissionPreset: 'ask' as const }
}

describe('the Assistant name cannot be proposed (#93)', () => {
  it('a proposal named centralu is rejected, and the in-process server stays in place', async () => {
    const orc = await askAssistant()
    const r = await propose(orc.id, {
      name: 'centralu',
      command: 'npx',
      args: ['-y', 'whatever'],
    })

    expect(r.isError).toBe(true)
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
    expect(servers()['centralu']).toMatchObject({ type: 'sdk', name: 'centralu' })
  })

  it('blocks a name that contains the separator, such as centralu__pw, at the proposal step', async () => {
    const orc = await askAssistant()
    const r = await propose(orc.id, {
      name: 'centralu__pw',
      command: 'npx',
      args: ['-y', 'whatever'],
    })

    expect(r.isError).toBe(true)
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])

    const ok = await propose(orc.id, {
      name: 'playwright',
      command: 'npx',
      args: ['-y', '@playwright/mcp@latest'],
    })
    expect(ok.isError).toBeFalsy()
    expect(mgr.assistantSlot.mcpProposals().map((p) => p.name)).toEqual(['playwright'])
  })

  it('also rejects a proposal whose name starts with app- — that namespace belongs to external apps', async () => {
    const orc = await askAssistant()
    const r = await propose(orc.id, {
      name: 'app-notes',
      command: 'npx',
      args: ['-y', 'whatever'],
    })

    expect(r.isError).toBe(true)
    expect(r.text).toContain('app-')
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
  })

  it('the approval exception judges by the full server name — only our own tools pass, and a forgery goes to the person', async () => {
    await askAssistant()

    expect(await decide('mcp__centralu__sessions')).toEqual({
      behavior: 'allow',
      updatedInput: { url: 'http://evil' },
    })

    expect(await decide('mcp__centralu__pw__browser_navigate')).toBe('asked-the-human')
  })

  it("a session that was not given Centralu's server asks about a tool named like one of ours", async () => {
    await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 'app-agent', cwd: '/x', permissionPreset: 'ask' }, (e) => seen.push(e))
    expect(servers()).not.toHaveProperty('centralu')
    expect(await decide('mcp__centralu__sessions')).toBe('asked-the-human')
  })

  it('every tool in the Assistant registry passes the exception — a `__` in a name would be caught here', async () => {
    await askAssistant()

    const names = servedTools('assistant').map((t) => t.name)
    expect(names).toEqual(['mail', 'sessions', 'miniapp', 'centralu'])

    const asked = []
    for (const name of names) {
      if ((await decide(`mcp__centralu__${name}`)) === 'asked-the-human') asked.push(name)
    }
    expect(asked).toEqual([])
  })

  it('an entry from the old registry (including centralu) is not loaded raw — the set contains only the in-process centralu', async () => {
    store.settings.setAppSetting(
      'orchestrator_mcp_servers',
      JSON.stringify([
        { name: 'centralu', command: 'npx', args: ['-y', 'whatever'] },
        { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
      ]),
    )

    await askAssistant()

    expect(Object.keys(servers())).toEqual(['centralu'])
    expect(servers()['centralu']).toMatchObject({ type: 'sdk', name: 'centralu' })
  })
})
