import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { launchRefusal, sessionLiveDefaults, type AdapterCapabilities, type ExternalSession, type LaunchDemands, type SessionInfo } from '@cc/protocol'
import { sessionDemands } from './tool-fit.js'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, type PeerScript } from '../adapters/acp/fake-peer.test-helpers.js'
import type { AgentAdapter, HistoryMessage, SessionHandle } from '../adapters/contract.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { ExternalConversations, type ExternalConversationsHost, type ExternalConversationsOwn } from './external-conversations.js'
import { SessionTable } from './session-core.js'
import { modulesOver, noModules } from './other-modules.test-helpers.js'

let store: Store
let meta: Map<string, SessionInfo>
let handles: Map<string, SessionHandle>
let listed: ExternalSession[] | Error
let lists: number
let reads: number
let history: HistoryMessage[]
let exclusive: boolean
let trusted: Set<string>

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, tool: 'claude', projectId: 'p1', externalId: null, importedFrom: null, ...extra }) as SessionInfo

const gate = modulesOver({ projects: { registry: { trustGate: (_: string | null, projectId: string | null) => (projectId !== null && trusted.has(projectId) ? null : 'not trusted') } } })

function host(): ExternalConversationsHost {
  const adapter = {
    descriptor: { label: 'Claude' },
    get capabilities() {
      return { exclusiveWriter: exclusive, keepsRepoFilesOut: true } as AdapterCapabilities
    },
    listExternalSessions: async () => {
      lists++
      if (listed instanceof Error) throw listed
      return listed
    },
    readExternalHistory: async () => {
      reads++
      return history
    },
  } as unknown as AgentAdapter
  return { store, meta, writeSession: new SessionTable().writeSession, handles, adapters: new Map([['claude', adapter]]), emit: () => {} }
}

function externals(h = host(), modules = gate): ExternalConversations {
  const projectTrusted = (projectId: string | null) => projectId !== null && trusted.has(projectId)
  const refusal = (tool: string, demands: LaunchDemands) => {
    const a = h.adapters.get(tool)
    return a ? launchRefusal(a.capabilities, a.descriptor.label, demands) : null
  }
  const untrusted = (m: SessionInfo) => (m.projectId !== null && !projectTrusted(m.projectId) ? 'not trusted' : null)
  const own: ExternalConversationsOwn = {
    access: { cwdFor: () => '/p' },
    toolRegistry: { refusal },
    processes: { startRefusal: (m: SessionInfo) => untrusted(m) ?? refusal(m.tool, sessionDemands({ projectTrusted: projectTrusted(m.projectId) })) },
  }
  return new ExternalConversations(h, () => own, modules)
}

beforeEach(() => {
  store = new Store()
  meta = new Map()
  handles = new Map()
  listed = []
  lists = 0
  reads = 0
  history = []
  exclusive = true
  trusted = new Set(['p1'])
})
afterEach(() => store.close())

const row = (externalId: string) => ({ externalId, updatedAt: 1 }) as ExternalSession

function storedSession(extra: Partial<SessionInfo>): SessionInfo {
  const m: SessionInfo = {
    id: 'a', projectId: 'p1', kind: 'worker', tool: 'opencode', externalId: 'x1', name: 'Work', autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: 'x1', worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...extra,
  }
  meta.set(m.id, m)
  store.sessions.upsertSession(m)
  return m
}

describe('who holds a conversation', () => {
  it('a live session holding it by its id or the one it resumed from, never the asking one or one asleep', () => {
    meta.set('a', session('a', { externalId: 'x1' }))
    meta.set('b', session('b', { importedFrom: 'x2' }))
    meta.set('asleep', session('asleep', { externalId: 'x3' }))
    handles.set('a', {} as SessionHandle)
    handles.set('b', {} as SessionHandle)
    const ext = externals()
    expect(ext.holderOf('x1')?.id).toBe('a')
    expect(ext.holderOf('x2')?.id).toBe('b')
    expect(ext.holderOf('x1', 'a')).toBeNull()
    expect(ext.holderOf('x3')).toBeNull()
  })
})

describe('whether a conversation is gone (#28)', () => {
  it('gone only when the full list says so; an unreadable or cut-short list never blocks', async () => {
    const ext = externals()
    const m = session('a', { externalId: 'x1' })
    listed = [row('other')]
    expect(await ext.externalGone(m, '/one')).toBe(true)
    listed = [row('x1')]
    expect(await ext.externalGone(m, '/two')).toBe(false)
    listed = new Error('the tool did not answer')
    expect(await ext.externalGone(m, '/three')).toBe(false)
    listed = Array.from({ length: 200 }, (_, i) => row(`r${i}`))
    expect(await ext.externalGone(m, '/four')).toBe(false)
    expect(await ext.externalGone(session('none'), '/five')).toBe(false)
  })

  it('the resumed-from original still there counts, and a folder is listed once within its 30 s', async () => {
    const ext = externals()
    listed = [row('orig')]
    expect(await ext.externalGone(session('a', { externalId: 'new', importedFrom: 'orig' }), '/p')).toBe(false)
    expect(await ext.externalGone(session('b', { externalId: 'orig' }), '/p')).toBe(false)
    expect(lists).toBe(1)
  })
})

describe("an ACP tool's conversations, where each list or read is a process of the tool (#2479)", () => {
  class Acp extends AcpAdapter {
    readonly tool = 'opencode'
  }
  const T0 = Date.parse('2026-11-01T00:00:00.000Z')
  const iso = (ms: number) => new Date(ms).toISOString()
  let conversation: { lines: [string, string][]; updatedAt: string }
  let listing: ((params: Record<string, unknown>) => unknown) | null
  let processes: number
  let loads: number
  const agent: PeerScript = (method, params, peer) => {
    if (method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } }
    if (method === 'session/list') return { result: listing?.(params) ?? { sessions: [{ sessionId: 'x1', cwd: '/p', title: 'Work', updatedAt: conversation.updatedAt }] } }
    loads++
    for (const [kind, text] of conversation.lines) peer.update(String(params.sessionId), { sessionUpdate: kind, content: { type: 'text', text } })
    return { result: null }
  }

  function world() {
    conversation = { lines: [['user_message_chunk', 'fix the test'], ['agent_message_chunk', 'Fixed it.']], updatedAt: iso(T0 - 60_000) }
    listing = null
    processes = 0
    loads = 0
    const acp = new Acp({ ...openCodeProfile(), launch: async () => ({ command: 'opencode', args: ['acp'] }), installedVersion: async () => null }, () => {
      processes++
      return new FakeAcpPeer(agent)
    })
    const h = host()
    h.adapters.set('opencode', acp)
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
    store.projects.addProject({ id: 'p2', path: '/q', name: 'p2' })
    return { acp, h, ext: () => externals(h) }
  }

  const stored = (extra: Partial<SessionInfo>) => storedSession({ createdAt: T0, ...extra })
  const texts = (id: string) => store.messages.loadMessages(id, 50).map((r) => (r.payload as { text?: string }).text)

  it('starts no list in a project that is not trusted, whatever the tool, in the refusal words (#2643)', async () => {
    const { ext } = world()
    expect(await ext().listExternalSessions('p2', 'opencode', 20)).toEqual({ supported: false, reason: 'not trusted', sessions: [] })
    expect(processes).toBe(0)
    expect(await ext().listExternalSessions('p1', 'opencode', 20)).toMatchObject({ supported: true, sessions: [{ externalId: 'x1' }] })
    expect(processes).toBe(1)
    listed = [row('c1')]
    expect(await ext().listExternalSessions('p2', 'claude', 20)).toEqual({ supported: false, reason: 'not trusted', sessions: [] })
    expect(lists).toBe(0)
    expect(await ext().listExternalSessions('p1', 'claude', 20)).toMatchObject({ supported: true, sessions: [{ externalId: 'c1' }] })
  })

  it('neither checks nor catches up an imported conversation in a project the tool may not run in', async () => {
    const { acp, ext } = world()
    conversation.updatedAt = iso(T0 + 3_600_000)
    const untrusted = stored({ projectId: 'p2' })
    expect(await ext().externalGone(untrusted, '/q')).toBe(false)
    expect(await ext().syncImportedHistory(untrusted, acp)).toBe(0)
    expect(processes).toBe(0)
    expect(await ext().externalGone(stored({ id: 'b', projectId: 'p1' }), '/p')).toBe(false)
    expect(processes).toBe(1)
  })

  it('takes a conversation for gone only from a complete list of its folder: not one cut by the page cap, nor one holding another folder', async () => {
    const { ext } = world()
    const m = stored({})
    listing = () => ({ sessions: [] })
    expect(await ext().externalGone(m, '/p')).toBe(true)
    listing = () => ({ sessions: [{ sessionId: 'x9', cwd: '/elsewhere', updatedAt: iso(T0) }] })
    expect(await ext().externalGone(m, '/p')).toBe(false)
    listing = (params) => ({ sessions: [{ sessionId: `p${Number(params.cursor ?? 0)}`, cwd: '/p', updatedAt: iso(T0) }], nextCursor: `${Number(params.cursor ?? 0) + 1}` })
    expect(await ext().externalGone(m, '/p')).toBe(false)
  })

  it('neither checks nor catches up a conversation born in Centralu; an imported one, and Claude’s born one at any time, are', async () => {
    const { acp, h, ext } = world()
    const born = stored({ importedFrom: null })
    conversation.updatedAt = iso(T0 + 3_600_000)
    expect(await ext().externalGone(born, '/p')).toBe(false)
    expect(await ext().syncImportedHistory(born, acp)).toBe(0)
    expect(processes).toBe(0)
    const imported = stored({ id: 'b' })
    expect(await ext().syncImportedHistory(imported, acp)).toBe(2)
    expect(processes).toBe(2)
    const claude = stored({ id: 'c', tool: 'claude', importedFrom: null, createdAt: 1_000 })
    store.messages.appendMessages([{ sessionId: 'c', seq: 1, role: 'assistant', kind: 'text', payload: { text: 'ours' }, ts: 1_000 }])
    listed = [{ externalId: 'x1', updatedAt: 2_000 } as ExternalSession]
    expect(await ext().externalGone(claude, '/p')).toBe(false)
    expect(lists).toBe(1)
    await ext().syncImportedHistory(claude, h.adapters.get('claude')!)
    expect(reads).toBe(1)
  })

  it('imports the lines, skips a change that is its own last turn within the slack, and attaches what was said outside after it', async () => {
    const { acp, ext } = world()
    const m = stored({})
    await ext().importHistory(m, acp, 'x1', '/p')
    expect(texts('a')).toEqual(['fix the test', 'Fixed it.'])
    expect(loads).toBe(1)

    conversation.updatedAt = iso(T0 + 5_000)
    expect(await ext().syncImportedHistory(m, acp)).toBe(0)
    expect(loads).toBe(1)

    conversation = { lines: [...conversation.lines, ['user_message_chunk', 'said in a terminal'], ['agent_message_chunk', 'A terminal answer.']], updatedAt: iso(T0 + 60_000) }
    expect(await ext().syncImportedHistory(m, acp)).toBe(2)
    expect(texts('a')).toEqual(['fix the test', 'Fixed it.', 'said in a terminal', 'A terminal answer.'])
    expect(loads).toBe(2)

    expect(await ext().syncImportedHistory(m, acp)).toBe(0)
    expect(loads).toBe(2)
  })

  it('reads a turn taken outside though a notice was written after it: only a turn row is its own last turn', async () => {
    const { acp, ext } = world()
    const m = stored({})
    await ext().importHistory(m, acp, 'x1', '/p')
    store.messages.appendMessages([{ sessionId: 'a', seq: 3, role: 'system', kind: 'marker', payload: { type: 'notice', text: 'later' }, ts: T0 + 70_000 }])
    conversation = { lines: [...conversation.lines, ['user_message_chunk', 'said in a terminal']], updatedAt: iso(T0 + 60_000) }
    expect(await ext().syncImportedHistory(m, acp)).toBe(1)
  })
})

describe('catching up in a project that is not trusted (#2643)', () => {
  it("reads no tool's history there, even one that keeps the project's files out", async () => {
    const h = host()
    const claude = h.adapters.get('claude')!
    const ext = externals(h, noModules)
    expect(await ext.syncImportedHistory(session('u', { projectId: 'p2', externalId: 'x1' }), claude)).toBe(0)
    expect(reads).toBe(0)
    await ext.syncImportedHistory(session('t', { projectId: 'p1', externalId: 'x1' }), claude)
    expect(reads).toBe(1)
  })
})

describe('catching up on a turn stored before a line in it was read as a message (#3113)', () => {
  it('leaves out only a line right before a call it holds, and adds what it missed in between and after', async () => {
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
    const m = storedSession({ tool: 'claude' })
    const call = (callId: string) => ({ type: 'tool_call' as const, sessionId: 'a', callId, summary: { tool: 'Read', title: callId, readOnly: true, paths: [] } })
    const base = { sessionId: 'a', ts: 1 }
    store.messages.appendMessages([
      { ...base, seq: 1, role: 'user', kind: 'text', payload: { text: 'fix it' } },
      { ...base, seq: 2, role: 'assistant', kind: 'reasoning', payload: { text: 'A thought.Reading the first file.' } },
      { ...base, seq: 3, role: 'system', kind: 'tool_call', payload: call('c1') },
      { ...base, seq: 4, role: 'assistant', kind: 'reasoning', payload: { text: 'Another thought.Reading the third file.' } },
      { ...base, seq: 5, role: 'system', kind: 'tool_call', payload: call('c3') },
    ])
    listed = [row('x1')]
    history = [
      { role: 'user', text: 'fix it' },
      { role: 'assistant', text: 'Reading the first file.' },
      { role: 'system', event: call('c1') },
      { role: 'assistant', text: 'Reading the second file.' },
      { role: 'system', event: call('c2') },
      { role: 'assistant', text: 'Reading the third file.' },
      { role: 'system', event: call('c3') },
      { role: 'assistant', text: 'All read.' },
    ]
    const h = host()
    expect(await externals(h).syncImportedHistory(m, h.adapters.get('claude')!)).toBe(3)
    const added = store.messages.loadMessages('a', 10).slice(5).map((r) => r.payload)
    expect(added).toMatchObject([{ text: 'Reading the second file.' }, { callId: 'c2' }, { text: 'All read.' }])
  })
})

describe('the catch-up marker (#162)', () => {
  it('stamped for a tool that writes alone, for a session with a conversation of its own', () => {
    meta.set('a', session('a', { externalId: 'x1' }))
    meta.set('fresh', session('fresh'))
    const ext = externals()
    ext.stampExternalSynced('a')
    ext.stampExternalSynced('fresh')
    expect(store.settings.appSetting('external_synced:a')).toMatch(/^\d+$/)
    expect(store.settings.appSetting('external_synced:fresh')).toBeNull()
    exclusive = false
    meta.set('b', session('b', { externalId: 'x2' }))
    ext.stampExternalSynced('b')
    expect(store.settings.appSetting('external_synced:b')).toBeNull()
  })
})
