import { describe, expect, it } from 'vitest'
import type { RoleName } from '../../adapters/contract/tool-contract.js'
import { servedTools } from '../../tools/runner.js'
import type { SessionToolCalls } from '../contract.js'
import { ClaudeServers } from './session-servers.js'

/**
 * What the in-process server registers — read from the SDK's own server, the list `tools/list`
 * answers from. `_meta['anthropic/alwaysLoad']` is how the SDK marks a tool loaded rather than
 * deferred behind tool search (sdk.d.ts, `alwaysLoad`).
 */
function registered(role: RoleName, run: SessionToolCalls['run'] = async () => ({ text: '' })) {
  const servers = new ClaudeServers({ sessionId: 'probe', opts: { sessionId: 'probe', cwd: '/tmp', permissionPreset: 'ask', centraluTools: { role, served: () => servedTools(role), run } } })
  servers.load()
  const server = servers.centraluToolsServer as unknown as {
    instance: {
      _registeredTools: Record<string, { _meta?: Record<string, unknown>; handler(args: unknown, extra: unknown): Promise<unknown> }>
      server: { _instructions?: string }
    }
  }
  const tools = Object.fromEntries(
    Object.entries(server.instance._registeredTools).map(([name, t]) => [name, t._meta?.['anthropic/alwaysLoad'] === true ? 'loaded' : 'deferred']),
  )
  return { tools, instructions: server.instance.server._instructions, handler: (name: string) => server.instance._registeredTools[name]!.handler }
}

describe('the Claude in-process server', () => {
  // Four tools at most, each of which a session reaches for unprompted: none waits behind tool search (#2633)
  it("serves each role's tools from the role table, every one loaded, with no instructions of its own", () => {
    for (const role of ['session', 'assistant'] as const) {
      const { tools, instructions } = registered(role)
      expect(tools, role).toEqual(Object.fromEntries(servedTools(role).map((t) => [t.name, 'loaded'])))
      // How the tools are used is the session's system prompt and their descriptions (adapters/contract/system-prompt.ts)
      expect(instructions ?? '', role).toBe('')
    }
    expect(Object.keys(registered('session').tools)).toEqual(['mail', 'sessions', 'app'])
    expect(Object.keys(registered('assistant').tools)).toEqual(['mail', 'sessions', 'app', 'centralu'])
  })

  it("hands every call to the session's one door with its tool, its arguments, the CLI's signal and the card id the CLI carries", async () => {
    const seen: unknown[] = []
    const { handler } = registered('session', async (name, input, call) => (seen.push({ name, input, call }), { text: 'answered' }))
    const signal = new AbortController().signal
    const out = await handler('sessions')({ action: 'find', args: { words: 'docs' } }, { signal, _meta: { 'claudecode/toolUseId': 'toolu_1' } })
    expect(out).toEqual({ content: [{ type: 'text', text: 'answered' }], isError: undefined })
    expect(seen).toEqual([{ name: 'sessions', input: { action: 'find', args: { words: 'docs' } }, call: { signal, callId: 'toolu_1' } }])
  })
})
