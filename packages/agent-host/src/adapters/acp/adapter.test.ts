import { describe, expect, it } from 'vitest'
import { launchRefusal, type AdapterCapabilities, type PermissionPreset } from '@cc/protocol'
import type { AgentSpawnSpec } from '../contract.js'
import { cursorProfile } from '../cursor-agent/index.js'
import { antigravityProfile } from '../antigravity/index.js'
import { openCodeProfile } from '../opencode/index.js'
import { AcpAdapter } from './adapter.js'
import { FakeAcpPeer, INIT_RESULT, type PeerScript } from './fake-peer.test-helpers.js'
import { ACP_CAPABILITIES, type AcpProfile } from './profile.js'

/**
 * What the ACP adapter starts a tool with, and what Cursor's profile lets it start under. The real-process side of each
 * is in `ends-with-host.test.ts` and `smoke:cursor`; these hold the declarations themselves: with either removed, every
 * other unit test still passes (#1562).
 */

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
  capabilities: { approvals: true, contextUsage: 'none', resume: true, autoTitle: true } as AdapterCapabilities,
  surface: undefined as never,
  launch: async () => ({ command: 'fake', args: ['acp'] }),
  detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
  installedVersion: async () => '0.0.1',
}

/** The specs the adapter's own start and the session's (`CreateSessionOpts.spawn`, a replay's) were each called with */
async function started(sessionSpawn: boolean): Promise<{ own: AgentSpawnSpec[]; session: AgentSpawnSpec[] }> {
  const own: AgentSpawnSpec[] = []
  const session: AgentSpawnSpec[] = []
  const adapter = new FakeAdapter(profile, (spec: AgentSpawnSpec) => (own.push(spec), new FakeAcpPeer(script)), 60_000)
  const spawn = (spec: AgentSpawnSpec) => (session.push(spec), new FakeAcpPeer(script))
  const s = await adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'auto', projectTrusted: true, ...(sessionSpawn ? { spawn } : {}) }, () => {})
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

describe("Cursor's presets", () => {
  const caps = cursorProfile().capabilities
  const refusal = (permissionPreset: PermissionPreset) => launchRefusal(caps, 'Cursor', { permissionPreset, projectTrusted: true })

  it('start it under Auto only: it writes without asking, so no preset that asks before a change can be kept', () => {
    expect(refusal('auto')).toBeNull()
    for (const p of ['safe', 'normal', 'edits'] as const) expect(refusal(p)).toMatch(/only under Auto/)
  })
})

describe('what the ACP tools keep alike', () => {
  it('is ACP_CAPABILITIES for all three, each overriding only what it measured different', () => {
    expect(cursorProfile().capabilities).toStrictEqual({ ...ACP_CAPABILITIES, contextUsage: 'none', presets: ['auto'] })
    expect(openCodeProfile().capabilities).toStrictEqual({ ...ACP_CAPABILITIES, instructionChannel: 'server' })
    expect(antigravityProfile().capabilities).toStrictEqual({
      ...ACP_CAPABILITIES,
      autoTitle: false,
      instructionChannel: 'developer',
      subagentTool: 'invoke_subagent',
      roleText: true,
    })
    expect(ACP_CAPABILITIES).toMatchObject({ approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: ['image', 'file'], midTurnInput: false, processModel: 'per-session', roleText: false })
    expect(ACP_CAPABILITIES.instructionChannel).toBeUndefined()
  })
})

describe('what an ACP tool says about its usage (#1623, #2459)', () => {
  it('has listUsage and localUsage only as its profile gives them: listUsage absent is a tool that reports no limits', async () => {
    const bare = new FakeAdapter(profile)
    expect(bare.listUsage).toBeUndefined()
    expect(bare.localUsage).toBeUndefined()
    const snapshot = { plan: 'Pro', windows: [], daily: [] }
    const given = new FakeAdapter({ ...profile, listUsage: async () => snapshot, localUsage: async () => ({ plan: 'Free' }) })
    await expect(given.listUsage?.()).resolves.toBe(snapshot)
    await expect(given.localUsage?.()).resolves.toEqual({ plan: 'Free' })
  })

  it("is Cursor's limits read with its own sign-in and its plan from its own command; OpenCode's providers' limits and its local totals; Antigravity's agent says its limits", () => {
    const cursor = new FakeAdapter(cursorProfile())
    expect(cursor.listUsage).toBeTypeOf('function')
    expect(cursor.localUsage).toBeTypeOf('function')
    const openCode = new FakeAdapter(openCodeProfile())
    expect(openCode.listUsage).toBeTypeOf('function')
    expect(openCode.localUsage).toBeTypeOf('function')
    const agy = new FakeAdapter(antigravityProfile())
    expect(agy.listUsage).toBeTypeOf('function')
    expect(agy.localUsage).toBeUndefined()
  })
})

describe('what an ACP tool says about its models (#2479)', () => {
  it('exposes listModels only when profile declares it (Antigravity, OpenCode), keeping Cursor isolated', () => {
    const cursor = new FakeAdapter(cursorProfile())
    expect(cursor.listModels).toBeUndefined()
    const openCode = new FakeAdapter(openCodeProfile())
    expect(openCode.listModels).toBeTypeOf('function')
    const agy = new FakeAdapter(antigravityProfile())
    expect(agy.listModels).toBeTypeOf('function')
  })
})
