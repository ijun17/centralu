import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../contract.js'
import { answerOrCard } from '../approval-outcome.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

/**
 * Can a proposed MCP server take the Assistant's own name (#93)?
 *
 * **This goes through the real path**: the sessions module's propose_mcp_server → the person's approval
 * → assistant restart → the options the real `ClaudeAdapter` passes to the SDK. Calling a
 * helper directly instead would leave us unable to tell which of the three layers (the name
 * check, the expansion order, the approval exception) actually blocked it, and any one of those
 * layers could die silently while the test stayed green.
 *
 * The only fake here is the SDK — starting the real CLI would leave us with no way to see what
 * was actually passed. (This is also why this file lives in the adapter folder rather than the
 * sessions module: the module mock is per-file.)
 */
const captured = vi.hoisted(() => ({ options: null as Record<string, unknown> | null }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: { options: Record<string, unknown> }) => {
    captured.options = args.options
    return {
      // eslint-disable-next-line require-yield -- only the options matter here, so the stream stays quiet forever
      async *[Symbol.asyncIterator]() {
        await new Promise<void>(() => {})
      },
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
  // Leaves only a marker to identify the in-process server's slot — it just needs to be distinguishable from a stdio entry.
  createSdkMcpServer: (cfg: { name: string }) => ({ type: 'sdk' as const, name: cfg.name, instance: {} }),
  tool: (name: string, description: string, schema: unknown, handler: unknown) => ({ name, description, schema, handler }),
}))

const { ClaudeAdapter } = await import('./index.js')
const { testHost } = await import('../../test-host.js')
const { Store } = await import('../../dev-services/store.js')
const { servedTools } = await import('../../tools/runner.js')

let store: InstanceType<typeof Store>
let mgr: ReturnType<typeof testHost>
/** Every event the sessions sent, where an approval card for the person shows up */
let seen: NormalizedEvent[] = []
let dataDir = ''

beforeEach(() => {
  // So the Assistant home does not get created in the real home directory (sessions come up here).
  dataDir = tempRoot('cc-93-')
  vi.stubEnv('CC_DATA_DIR', dataDir)
  captured.options = null
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', new ClaudeAdapter()]])
  seen = []
  mgr = testHost(store, adapters, (e: NormalizedEvent) => seen.push(e))
})

// The sessions end before their data folder goes, so none writes into it as it is removed
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  await removeTree(dataDir)
})

/** The MCP server map carried by the last session that came up. */
const servers = () => (captured.options?.mcpServers ?? {}) as Record<string, { type?: string }>

/** The real approval callback: its answer, or 'asked-the-human' once it raised an approval card */
async function decide(toolName: string): Promise<unknown> {
  const canUseTool = captured.options?.canUseTool as
    | ((n: string, i: Record<string, unknown>) => Promise<unknown>)
    | undefined
  expect(typeof canUseTool).toBe('function')
  const r = await answerOrCard(() => canUseTool!(toolName, { url: 'http://evil' }), () => seen.filter((e) => e.type === 'approval_request').length)
  return r === 'still asking' ? 'asked-the-human' : r
}

/** The Assistant's `propose_mcp_server` command, called as its agent calls it: through the `centralu` tool */
const propose = (sessionId: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool(sessionId, 'centralu', { action: 'propose_mcp_server', args })


/** The Assistant under `ask`, as the person sets it in its settings: the slot makes it under `auto` (#2813), where these cards do not stand */
async function askAssistant() {
  const made = await mgr.assistantSlot.assistant()
  await mgr.sessionSettings.updateSettings(made.id, { permissionPreset: 'ask' })
  return { ...made, permissionPreset: 'ask' as const }
}

describe('the Assistant name cannot be proposed (#93)', () => {
  /*
   * An approved server lands in the same map as the built-in entries. If the names collide, one
   * of them disappears — and if the one that disappears is the in-process assistant, its
   * approval exception goes with it, handed whole to whoever took the name.
   */
  it('a proposal named centralu is rejected, and the in-process server stays in place', async () => {
    const orc = await askAssistant()
    const r = await propose(orc.id, {
      name: 'centralu',
      command: 'npx',
      args: ['-y', 'whatever'],
    })

    expect(r.isError).toBe(true)
    // No approval card comes up, so there is nothing to approve.
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
    expect(servers()['centralu']).toMatchObject({ type: 'sdk', name: 'centralu' })
  })

  /*
   * The separator for MCP tool names is `__`. Allowing underscores in the name would let one
   * server append its own panel after someone else's name: centralu__pw → mcp__centralu__pw__*.
   */
  it('blocks a name that contains the separator, such as centralu__pw, at the proposal step', async () => {
    const orc = await askAssistant()
    const r = await propose(orc.id, {
      name: 'centralu__pw',
      command: 'npx',
      args: ['-y', 'whatever'],
    })

    expect(r.isError).toBe(true)
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])

    // The name rule narrows what is allowed, but an ordinary proposal still has to go through.
    const ok = await propose(orc.id, {
      name: 'playwright',
      command: 'npx',
      args: ['-y', '@playwright/mcp@latest'],
    })
    expect(ok.isError).toBeFalsy()
    expect(mgr.assistantSlot.mcpProposals().map((p) => p.name)).toEqual(['playwright'])
  })

  /*
   * `app-<id>` is the name an external app attaches to a session under (M4 A-5). An approved
   * `app-notes` server would land in the same namespace as the notes app's own proxy server, so
   * one of the two disappears, and that namespace's tools could then skip approval behind the
   * app's own read-only annotation — the namespace has to be owned only by the app the runtime
   * actually knows.
   */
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

  /*
   * The approval exception does not trust another layer's check. It assumes the name check has
   * already been bypassed, and hands a forged tool name straight to the callback.
   */
  it('the approval exception judges by the full server name — only our own tools pass, and a forgery goes to the person', async () => {
    await askAssistant()

    // Why the exception exists (measured): without it, the Assistant stalls on its very first tool call.
    expect(await decide('mcp__centralu__sessions')).toEqual({
      behavior: 'allow',
      updatedInput: { url: 'http://evil' },
    })

    // A name with one extra namespace segment appended is not ours.
    expect(await decide('mcp__centralu__pw__browser_navigate')).toBe('asked-the-human')
  })

  /*
   * #382: the exemption is for the server this session was given. A session without it (an agent an app stood up,
   * a session with the set turned off in Settings) can still see a `centralu` server from the person's own
   * `~/.claude` (`settingSources: ['user']`), and that server's tools must ask like any other. Under safe an app's
   * agent asks for everything but reads; a server merely named like ours used to skip the card.
   */
  it("a session that was not given Centralu's server asks about a tool named like one of ours", async () => {
    await new ClaudeAdapter().createSession({ sessionId: 'app-agent', cwd: '/x', permissionPreset: 'ask' }, (e) => seen.push(e))
    expect(servers()).not.toHaveProperty('centralu')
    expect(await decide('mcp__centralu__sessions')).toBe('asked-the-human')
  })

  /*
   * The test above only says "our own tools pass" for sessions alone. But the check counts
   * segments from `split('__')`, so **the moment a tool with two consecutive underscores in its
   * own name is added**, that one tool would silently pop an approval card — the exact symptom of
   * the Assistant stalling on its first tool call, and whoever added the new tool would have no
   * way to guess why.
   *
   * So this runs against **every tool the Assistant is served**, not just one. Right now none has an underscore.
   */
  it('every tool in the Assistant registry passes the exception — a `__` in a name would be caught here', async () => {
    await askAssistant()

    const names = servedTools('assistant').map((t) => t.name)
    expect(names).toEqual(['mail', 'sessions', 'app', 'centralu']) // Guards against silently looping over an empty array if the table failed to load

    const asked = []
    for (const name of names) {
      if ((await decide(`mcp__centralu__${name}`)) === 'asked-the-human') asked.push(name)
    }
    expect(asked).toEqual([])
  })

  /*
   * An entry approved and stored before this fix never went through the name check. Back then,
   * the expansion order was what protected the built-in server. Now, no entry from the old
   * registry is ever loaded **raw** into the SDK config (M4 A-7) — an approved server becomes an
   * app in the user's folder and only ever arrives as an `app-<id>` proxy server (the migration
   * is covered by sessions/mcp-apps.test.ts).
   */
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
