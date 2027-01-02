import { describe, expect, it } from 'vitest'
import type { AgentSpawnSpec } from '../contract.js'
import { grokProfile } from '../grok/index.js'
import { antigravityProfile } from '../antigravity/index.js'
import { openCodeProfile } from '../opencode/index.js'
import { AcpAdapter } from './adapter.js'
import { FakeAcpPeer, INIT_RESULT, type PeerScript } from './fake-peer.test-helpers.js'
import { ACP_CAPABILITIES, type AcpProfile } from './profile.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const script: PeerScript = (method) => {
  if (method === 'initialize') return { result: INIT_RESULT }
  if (method === 'session/new') return { result: { sessionId: 'ses-a' } }
  return { result: null }
}

const profile: AcpProfile = {
  descriptor: { name: 'fake', label: 'Fake', mark: 'F', install: 'install it', login: 'log in' },
  capabilities: { verbosities: [], exclusiveWriter: false },
  surface: undefined as never,
  launch: async () => ({ command: 'fake', args: ['acp'] }),
  detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
  installedVersion: async () => '0.0.1',
}

async function started(sessionSpawn: boolean): Promise<{ own: AgentSpawnSpec[]; session: AgentSpawnSpec[] }> {
  const own: AgentSpawnSpec[] = []
  const session: AgentSpawnSpec[] = []
  const adapter = new FakeAdapter(profile, (spec: AgentSpawnSpec) => (own.push(spec), new FakeAcpPeer(script)), 60_000)
  const spawn = (spec: AgentSpawnSpec) => (session.push(spec), new FakeAcpPeer(script))
  const s = await adapter.createSession({ sessionId: 's1', cwd: '/work', projectTrusted: true, ...(sessionSpawn ? { spawn } : {}) }, () => {})
  await s.dispose()
  return { own, session }
}

describe('the ACP adapter', () => {
  it('starts a tool it spawns itself to end with this host', async () => {
    const { own, session } = await started(false)
    expect(own[0]?.endsWithHost).toBe(true)
    expect(session).toEqual([])
  })

  it("starts it through a session's own start when one is given, in place of its own", async () => {
    const { own, session } = await started(true)
    expect(session[0]?.endsWithHost).toBe(true)
    expect(own).toEqual([])
  })
})

describe('what the ACP tools keep alike', () => {
  it('reads the size with each answer for Grok, whose own reading then stands over an estimate, and not for OpenCode', () => {
    expect([grokProfile(), openCodeProfile()].map((p) => new FakeAdapter(p).contextAtRequest)).toEqual([true, false])
  })

  it('is ACP_CAPABILITIES for each, each overriding only what it measured different', () => {
    expect(grokProfile().capabilities).toStrictEqual({ ...ACP_CAPABILITIES, instructionChannel: 'developer' })
    expect(openCodeProfile().capabilities).toStrictEqual({ ...ACP_CAPABILITIES, instructionChannel: 'server' })
    expect(antigravityProfile().capabilities).toStrictEqual({ ...ACP_CAPABILITIES, instructionChannel: 'developer' })
    expect(ACP_CAPABILITIES.instructionChannel).toBeUndefined()
  })
})

describe('what an ACP tool says about its usage (#1623, #2459)', () => {
  it('has listUsage and localUsage only as its profile gives them: listUsage absent is a tool that reports no limits', async () => {
    const bare = new FakeAdapter(profile)
    expect(bare.listUsage).toBeUndefined()
    expect(bare.localUsage).toBeUndefined()
    const snapshot = { plan: 'Pro', windows: [], daily: [] }
    const local = { totals: { scope: 'all time', rows: [] } }
    const given = new FakeAdapter({ ...profile, listUsage: async () => snapshot, localUsage: async () => local })
    await expect(given.listUsage?.()).resolves.toBe(snapshot)
    await expect(given.localUsage?.()).resolves.toBe(local)
  })

  it("is OpenCode's local totals alone; Antigravity's agent says its limits; Grok reports none", () => {
    const grok = new FakeAdapter(grokProfile())
    expect(grok.listUsage).toBeUndefined()
    expect(grok.localUsage).toBeUndefined()
    const openCode = new FakeAdapter(openCodeProfile())
    expect(openCode.listUsage).toBeUndefined()
    expect(openCode.localUsage).toBeTypeOf('function')
    const agy = new FakeAdapter(antigravityProfile())
    expect(agy.listUsage).toBeTypeOf('function')
    expect(agy.localUsage).toBeUndefined()
  })
})

describe('what an ACP tool says about its models (#2479)', () => {
  it('is what the last session of any agent offered, with nothing declared in its profile', async () => {
    const script: PeerScript = (method) => {
      if (method === 'initialize') return { result: INIT_RESULT }
      return { result: { sessionId: 'a', configOptions: [{ id: 'llm', category: 'model', type: 'select', currentValue: 'one', options: [{ value: 'one' }, { value: 'two' }] }] } }
    }
    const adapter = new FakeAdapter({ ...profile, descriptor: { ...profile.descriptor, name: 'plain' }, launch: async () => ({ command: 'plain', args: [] }), installedVersion: async () => null }, () => new FakeAcpPeer(script))
    await expect(adapter.listModels()).rejects.toThrow('A running session is required')
    const session = await adapter.createSession({ sessionId: 's', cwd: '/work' }, () => {})
    expect((await adapter.listModels()).map((m) => m.id)).toEqual(['one', 'two'])
    await session.dispose()
  })

  it("lists the installed version's models also after a session still on the older version changed its own", async () => {
    const offer = (...models: string[]) => [{ id: 'model', type: 'select', currentValue: models[0], options: models.map((value) => ({ value })) }]
    const peerOf = (version: string, ...models: string[]) =>
      new FakeAcpPeer((method) => ({ result: method === 'initialize' ? { ...INIT_RESULT, agentInfo: { name: 'two', version } } : { sessionId: `on-${version}`, configOptions: offer(...models) } }))
    const older = peerOf('2.7.0', 'old')
    const peers = [older, peerOf('2.8.0', 'new-1', 'new-2')]
    const adapter = new FakeAdapter({ ...profile, descriptor: { ...profile.descriptor, name: 'two' }, installedVersion: async () => '2.8.0' }, () => peers.shift()!)
    const first = await adapter.createSession({ sessionId: 'first', cwd: '/work' }, () => {})
    const second = await adapter.createSession({ sessionId: 'second', cwd: '/work' }, () => {})
    older.update('on-2.7.0', { sessionUpdate: 'config_option_update', configOptions: offer('old', 'older') })
    await older.ask('after/update', {})
    await first.dispose()
    expect((await adapter.listModels()).map((m) => m.id)).toEqual(['new-1', 'new-2'])
    await second.dispose()
  })
})
