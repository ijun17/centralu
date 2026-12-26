import { describe, expect, it } from 'vitest'
import type { RoleName } from '../../adapters/contract/tool-contract.js'
import { hostDrain } from '../../drain.js'
import { servedTools } from '../../tools/runner.js'
import type { SessionToolCalls } from '../contract.js'
import { ClaudeServers } from './session-servers.js'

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
  it("serves each role's tools from the role table, every one loaded, with no instructions of its own", () => {
    for (const role of ['session', 'assistant'] as const) {
      const { tools, instructions } = registered(role)
      expect(tools, role).toEqual(Object.fromEntries(servedTools(role).map((t) => [t.name, 'loaded'])))
      expect(instructions ?? '', role).toBe('')
    }
    expect(Object.keys(registered('session').tools)).toEqual(['mail', 'sessions', 'miniapp'])
    expect(Object.keys(registered('assistant').tools)).toEqual(['mail', 'sessions', 'miniapp', 'centralu'])
  })

  it("hands every call to the session's one door with its tool, its arguments, the CLI's signal and the card id the CLI carries", async () => {
    const seen: unknown[] = []
    const { handler } = registered('session', async (name, input, call) => (seen.push({ name, input, call }), { text: 'answered' }))
    const signal = new AbortController().signal
    const out = await handler('sessions')({ action: 'find', args: { words: 'docs' } }, { signal, _meta: { 'claudecode/toolUseId': 'toolu_1' } })
    expect(out).toEqual({ content: [{ type: 'text', text: 'answered' }], isError: undefined })
    expect(seen).toEqual([{ name: 'sessions', input: { action: 'find', args: { words: 'docs' } }, call: { signal, callId: 'toolu_1' } }])
  })

  it('a running call is named by its tool and its own action, with nothing of what it was given', async () => {
    const running: string[] = []
    const { handler } = registered('assistant', async () => (running.push(...hostDrain.calls().map((c) => c.label)), { text: '' }))
    await handler('sessions')({ action: 'find', args: { words: 'private words' } }, {})
    await handler('miniapp')({ action: 'call', args: { miniapp: 'private-app', tool: 'private_tool' } }, {})
    await handler('centralu')({ action: 'private words', args: {} }, {})
    expect(running).toEqual(['tool centralu/sessions find', 'tool centralu/miniapp call', 'tool centralu/centralu'])
  })
})
