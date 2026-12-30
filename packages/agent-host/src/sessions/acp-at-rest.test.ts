import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../adapters/acp/fake-peer.test-helpers.js'
import type { AcpProfile } from '../adapters/acp/profile.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { grokProfile } from '../adapters/grok/index.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import { SessionSleeper } from './sleep.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const MINUTE_MS = 60_000
const folder = temporaryFolder('acp-at-rest-')
afterAll(() => folder.remove())

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => void vi.useRealTimers())

class GrokOnPeer extends AcpAdapter {
  readonly tool = 'grok'
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}
const textOf = (p: FakeAcpPeer) => p.received.flatMap((m) => (m.method === 'session/prompt' ? [(m.params as { prompt: { text: string }[] }).prompt.at(-1)!.text] : []))

async function rested(tool: 'opencode' | 'grok', profile: AcpProfile, left = () => false) {
  const peers: FakeAcpPeer[] = []
  const spawn = () => {
    const peer = new FakeAcpPeer((method, params) => {
      if (method === 'initialize') return { result: INIT_RESULT }
      if (method === 'session/new' || method === 'session/load') {
        if (tool === 'opencode') setImmediate(() => peer.update('ses', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: '' }] }))
        return { result: { sessionId: 'ses' } }
      }
      if (method !== 'session/prompt') return { result: {} }
      if (JSON.stringify(params).includes('/goal')) return { hold: true }
      const compact = JSON.stringify(params).includes('/compact')
      if (compact && tool === 'opencode') for (const status of ['in_progress', 'completed']) peer.update('ses', { sessionUpdate: 'compaction_update', compactionId: 'c', status })
      peer.update('ses', { sessionUpdate: 'usage_update', used: compact ? 112_000 : 120_000, size: 200_000 })
      return { result: { stopReason: 'end_turn' } }
    })
    peers.push(peer)
    return Object.assign(peer, { commandsLeft: left })
  }
  class Adapter extends AcpAdapter {
    readonly tool = tool
  }
  const adapter = new Adapter({ ...profile, launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }, spawn, 60_000)
  const events: NormalizedEvent[] = []
  const host = testHost(new Store(), new Map([[tool, adapter]]), (e) => events.push(e))
  const project = await trustedProject(host, folder.path)
  const { id } = await host.starts.createSession({ projectId: project.id, cwd: project.path, tool })
  await host.inputs.send(id, 'go')
  await settle()
  const sleeper = new SessionSleeper({ sessions: host.table, processes: host.processes, canSleep: () => adapter.capabilities.sleep === true })
  host.context.start()
  const compactions = () => peers.flatMap(textOf).filter((text) => text === '/compact').length
  const compacts = async (minutes: number) => {
    const before = compactions()
    vi.advanceTimersByTime(minutes * MINUTE_MS)
    await settle()
    return compactions() - before
  }
  const sleeps = async (minutes: number) => {
    vi.setSystemTime(Date.now() + minutes * MINUTE_MS)
    return (await sleeper.sweep()).length
  }
  return { host, id, peers, events, compacts, sleeps, row: () => host.table.listSessions().find((s) => s.id === id)! }
}

describe.each([['opencode', openCodeProfile], ['grok', grokProfile]] as const)('%s at rest', (tool, profile) => {
  it('sleeps after 15 quiet minutes, and the next message goes on in the same conversation', async () => {
    const w = await rested(tool, profile())
    expect(await w.sleeps(14)).toBe(0)
    expect(await w.sleeps(1)).toBe(1)
    expect(w.row().live).toBe(false)
    await w.host.inputs.send(w.id, 'more')
    await settle()
    expect(w.peers).toHaveLength(2)
    expect(w.peers[1]!.received.find((m) => m.method === 'session/load')).toMatchObject({ params: { sessionId: 'ses' } })
    expect(textOf(w.peers[1]!)).toEqual(['more'])
  })

  it('neither sleeps nor is compacted while a command it left behind runs, which its end would stop', async () => {
    let left = true
    const w = await rested(tool, profile(), () => left)
    expect(await w.compacts(11)).toBe(0)
    expect(await w.sleeps(16)).toBe(0)
    expect(await w.host.processes.sleepSession(w.id)).toBe(false)
    left = false
    expect(await w.sleeps(0)).toBe(1)
  })
})

describe('OpenCode', () => {
  it('is compacted once at rest, also right after a start without a turn, and shows the number it gave', async () => {
    const w = await rested('opencode', openCodeProfile())
    await w.host.processes.restartSession(w.id)
    expect(await w.compacts(9)).toBe(0)
    expect(await w.compacts(2)).toBe(1)
    expect(textOf(w.peers[1]!)).toEqual(['/compact'])
    expect(w.events.filter((e) => e.type === 'compaction')).toMatchObject([{ failed: false }])
    expect(w.row().context).toMatchObject({ used: 112_000, window: 200_000 })
    expect(await w.compacts(31)).toBe(0)
  })
})

describe("the rows of Grok's background work when its process is gone", () => {
  for (const moment of ['at rest', 'in a turn', 'closed'] as const) {
    it(`are stopped, and the session can rest: ${moment}`, async () => {
      const peer = new FakeAcpPeer((method) => (method === 'initialize' ? { result: INIT_RESULT } : method === 'session/new' ? { result: { sessionId: 'ses' } } : method === 'session/prompt' && moment === 'in a turn' ? { hold: true } : { result: method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }))
      const adapter = new GrokOnPeer({ ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }, () => peer, 60_000)
      const host = testHost(new Store(), new Map([['grok', adapter]]), () => {})
      const project = await trustedProject(host, folder.path)
      const { id } = await host.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'grok' })
      const rows = () => host.table.listSessions().find((s) => s.id === id)!.backgroundTasks.map((t) => `${t.description} ${t.status}`)
      await host.inputs.send(id, 'go')
      await settle()
      peer.write({ jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: 'ses', update: { sessionUpdate: 'background_tasks', tasks: [{ task_id: 'c', kind: 'bash', status: 'running', command: 'npm run dev' }] } } })
      await settle()
      expect(rows()).toEqual(['npm run dev running'])
      if (moment === 'closed') await host.processes.closeProcess(id, () => {})
      else peer.exit(1)
      await settle()
      expect(rows()).toEqual(['npm run dev stopped'])
    })
  }
})

describe("Grok's goal", () => {
  it.each([
    ['going in circles', 'end_turn'],
    ['at its limit of turns', 'cancelled'],
  ])('keeps the session busy during its rounds, and not when Grok ended the turn %s and left it active', async (_what, stopReason) => {
    const w = await rested('grok', grokProfile())
    await w.host.inputs.send(w.id, '/goal make it')
    for (const rounds of [0, 1]) w.peers[0]!.write({ jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: 'ses', update: { sessionUpdate: 'goal_updated', objective: 'make it', status: 'active', total_worker_rounds: rounds, tokens_used: 1 } } })
    await settle()
    expect(w.row().goal).toMatchObject({ status: 'active', iterations: 1 })
    expect(w.host.processes.sessionIdle(w.id)).toEqual({ idle: false, reason: 'turn' })
    expect(await w.sleeps(16)).toBe(0)
    w.peers[0]!.release('session/prompt', { result: { stopReason } })
    await settle()
    expect(w.row().goal).toMatchObject({ status: 'active' })
    expect(w.host.processes.sessionIdle(w.id)).toEqual({ idle: true })
    expect(await w.sleeps(16)).toBe(1)
  })
})
