import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults, type AdapterCapabilities, type ExternalSession, type SessionInfo } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, type PeerScript } from '../adapters/acp/fake-peer.test-helpers.js'
import type { AgentAdapter, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { ExternalConversations, type ExternalConversationsHost } from './external-conversations.js'

/*
 * The tools' own conversations on their own (#428): which live session holds one, whether one is gone, and when the
 * catch-up marker is stamped. Import and catch-up run over the real manager (manager-resume.test.ts, history sync).
 */

let store: Store
let meta: Map<string, SessionInfo>
let handles: Map<string, SessionHandle>
let listed: ExternalSession[] | Error
let lists: number
let exclusive: boolean

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, tool: 'claude', projectId: 'p1', externalId: null, importedFrom: null, ...extra }) as SessionInfo

function host(): ExternalConversationsHost {
  const adapter = {
    get capabilities() {
      return { exclusiveWriter: exclusive } as AdapterCapabilities
    },
    listExternalSessions: async () => {
      lists++
      if (listed instanceof Error) throw listed
      return listed
    },
  } as unknown as AgentAdapter
  return {
    store,
    meta,
    handles,
    adapters: new Map([['claude', adapter]]),
    emit: () => {},
    cwdFor: () => '/p',
  }
}

beforeEach(() => {
  store = new Store()
  meta = new Map()
  handles = new Map()
  listed = []
  lists = 0
  exclusive = true
})
afterEach(() => store.close())

const row = (externalId: string) => ({ externalId, updatedAt: 1 }) as ExternalSession

describe('who holds a conversation', () => {
  it('a live session holding it by its id or the one it resumed from, never the asking one or one asleep', () => {
    meta.set('a', session('a', { externalId: 'x1' }))
    meta.set('b', session('b', { importedFrom: 'x2' }))
    meta.set('asleep', session('asleep', { externalId: 'x3' }))
    handles.set('a', {} as SessionHandle)
    handles.set('b', {} as SessionHandle)
    const ext = new ExternalConversations(host())
    expect(ext.holderOf('x1')?.id).toBe('a')
    expect(ext.holderOf('x2')?.id).toBe('b')
    expect(ext.holderOf('x1', 'a')).toBeNull()
    expect(ext.holderOf('x3')).toBeNull()
  })
})

describe('whether a conversation is gone (#28)', () => {
  it('gone only when the full list says so; an unreadable or cut-short list never blocks', async () => {
    const ext = new ExternalConversations(host())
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
    const ext = new ExternalConversations(host())
    listed = [row('orig')]
    expect(await ext.externalGone(session('a', { externalId: 'new', importedFrom: 'orig' }), '/p')).toBe(false)
    expect(await ext.externalGone(session('b', { externalId: 'orig' }), '/p')).toBe(false)
    expect(lists).toBe(1)
  })
})

describe("an ACP tool's conversation imported, then taken on outside Centralu (#2479)", () => {
  class Acp extends AcpAdapter {
    readonly tool = 'claude'
  }
  /** What the agent keeps: the conversation's lines, and when it last changed */
  let conversation: { lines: [string, string][]; updatedAt: string }
  let loads: number
  const agent: PeerScript = (method, params, peer) => {
    if (method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } }
    if (method === 'session/list') return { result: { sessions: [{ sessionId: 'x1', cwd: '/p', title: 'Work', updatedAt: conversation.updatedAt }] } }
    loads++
    for (const [kind, text] of conversation.lines) peer.update(String(params.sessionId), { sessionUpdate: kind, content: { type: 'text', text } })
    return { result: null }
  }
  const adapter = () =>
    new Acp(
      {
        descriptor: { name: 'claude', label: 'Tool', mark: 'T', install: 'install it', login: 'log in' },
        capabilities: { exclusiveWriter: false } as AdapterCapabilities,
        surface: undefined as never,
        launch: async () => ({ command: 'tool', args: ['acp'] }),
        detect: async () => ({ tool: 'claude', installed: true, loggedIn: true, detail: '' }),
        installedVersion: async () => null,
      },
      () => new FakeAcpPeer(agent),
    )

  it('imports the read-back lines, attaches only what was said outside after them, and reads nothing when the list says nothing changed', async () => {
    conversation = { lines: [['user_message_chunk', 'fix the test'], ['agent_message_chunk', 'Fixed it.']], updatedAt: '2026-11-01T00:00:00.000Z' }
    loads = 0
    const acp = adapter()
    const h = host()
    h.adapters.set('claude', acp)
    const ext = new ExternalConversations(h)
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
    const m: SessionInfo = {
      id: 'a', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: 'x1', name: 'Work', autoNamed: false, state: 'idle',
      lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
      verbosity: null, serviceTier: null, permissionPreset: 'safe', importedFrom: 'x1', worktree: null,
      parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    }
    meta.set('a', m)
    store.sessions.upsertSession(m)
    await ext.importHistory(m, acp, 'x1', '/p')
    const texts = () => store.messages.loadMessages('a', 50).map((r) => (r.payload as { text?: string }).text)
    expect(texts()).toEqual(['fix the test', 'Fixed it.'])

    conversation = { lines: [...conversation.lines, ['user_message_chunk', 'said in a terminal'], ['agent_message_chunk', 'A terminal answer.']], updatedAt: '2026-11-02T00:00:00.000Z' }
    expect(await ext.syncImportedHistory(m, acp)).toBe(2)
    expect(texts()).toEqual(['fix the test', 'Fixed it.', 'said in a terminal', 'A terminal answer.'])
    expect(loads).toBe(2)

    // The list cache is the host's for 30 s; a new host reads the list again, which says the conversation did not change
    const later = new ExternalConversations(h)
    expect(await later.syncImportedHistory(m, acp)).toBe(0)
    expect(loads).toBe(2)
  })
})

describe('the catch-up marker (#162)', () => {
  it('stamped for a tool that writes alone, for a session with a conversation of its own', () => {
    meta.set('a', session('a', { externalId: 'x1' }))
    meta.set('fresh', session('fresh'))
    const ext = new ExternalConversations(host())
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
