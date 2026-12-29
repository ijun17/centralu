import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordedRowKind, sessionLiveDefaults, type AdapterCapabilities, type ExternalSession, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, type PeerScript } from '../adapters/acp/fake-peer.test-helpers.js'
import { readClaudeHistory } from '../adapters/claude/history.js'
import type { AgentAdapter, HistoryMessage } from '../adapters/contract.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { ExternalConversations, type ExternalConversationsHost, type ExternalConversationsOwn } from './external-conversations.js'
import { SessionTable } from './session-core.js'
import { modulesOver, noModules } from './other-modules.test-helpers.js'

let store: Store
let meta: Map<string, SessionInfo>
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
      return { exclusiveWriter: exclusive } as AdapterCapabilities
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
  return { store, meta, writeSession: new SessionTable().writeSession, adapters: new Map([['claude', adapter]]), emit: () => {} }
}

function externals(h = host(), modules = gate): ExternalConversations {
  const own: ExternalConversationsOwn = {
    access: { cwdFor: () => '/p' },
    starts: { untrusted: (projectId) => (projectId !== null && !trusted.has(projectId) ? 'not trusted' : null) },
  }
  return new ExternalConversations(h, () => own, modules)
}

beforeEach(() => {
  store = new Store()
  meta = new Map()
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
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, importedFrom: 'x1', worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...extra,
  }
  meta.set(m.id, m)
  store.sessions.upsertSession(m)
  return m
}

describe('listing a folder to catch up (#3321)', () => {
  afterEach(() => vi.useRealTimers())

  it('happens once within 30 s, whichever of its conversations asks, also one that is not in the list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const h = host()
    const claude = h.adapters.get('claude')!
    const ext = externals(h)
    listed = [row('x1'), row('x2')]
    const catchUp = (externalId: string) => ext.syncImportedHistory(session(externalId, { externalId }), claude)
    for (const id of ['x1', 'x2', 'younger-than-the-list', 'x1']) await catchUp(id)
    expect(lists).toBe(1)
    vi.advanceTimersByTime(29_999)
    await catchUp('x2')
    expect(lists).toBe(1)
    vi.advanceTimersByTime(1)
    await catchUp('x2')
    expect(lists).toBe(2)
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

  it('does not catch up an imported conversation in a project the tool may not run in', async () => {
    const { acp, ext } = world()
    conversation.updatedAt = iso(T0 + 3_600_000)
    const untrusted = stored({ projectId: 'p2' })
    expect(await ext().syncImportedHistory(untrusted, acp)).toBe(0)
    expect(processes).toBe(0)
    expect(await ext().syncImportedHistory(stored({ id: 'b', projectId: 'p1' }), acp)).toBe(2)
    expect(processes).toBe(2)
  })

  it('does not catch up a conversation born in Centralu; an imported one, and Claude’s born one at any time, are', async () => {
    const { acp, h, ext } = world()
    const born = stored({ importedFrom: null })
    conversation.updatedAt = iso(T0 + 3_600_000)
    expect(await ext().syncImportedHistory(born, acp)).toBe(0)
    expect(processes).toBe(0)
    const imported = stored({ id: 'b' })
    expect(await ext().syncImportedHistory(imported, acp)).toBe(2)
    expect(processes).toBe(2)
    const claude = stored({ id: 'c', tool: 'claude', importedFrom: null, createdAt: 1_000 })
    store.messages.appendMessages([{ sessionId: 'c', seq: 1, role: 'assistant', kind: 'text', payload: { text: 'ours' }, ts: 1_000 }])
    listed = [{ externalId: 'x1', updatedAt: 2_000 } as ExternalSession]
    await ext().syncImportedHistory(claude, h.adapters.get('claude')!)
    expect([lists, reads]).toEqual([1, 1])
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

it('an imported line is stored under the id the tool gave it, where a live one has it', async () => {
  store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
  const m = storedSession({ tool: 'claude' })
  history = [{ role: 'user', text: 'ask', id: 'u1' }, { role: 'assistant', text: 'answer', id: 'm1' }, { role: 'system', event: { type: 'compaction', sessionId: '', id: 'c1', failed: false } }]
  const h = host()
  await externals(h).importHistory(m, h.adapters.get('claude')!, 'x1', '/p')
  expect(store.messages.loadMessages('a', 10).map((r) => r.payload)).toMatchObject([{ text: 'ask', transcript: true, inputId: 'u1' }, { text: 'answer', messageId: 'm1' }, { type: 'compaction', id: 'c1' }])
})

describe('catching up on a turn stored before a line in it was read as a message (#3113)', () => {
  it('adds what it missed, and once more the short progress lines the rows hold as thinking', async () => {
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
    expect(await externals(h).syncImportedHistory(m, h.adapters.get('claude')!)).toBe(5)
    const added = store.messages.loadMessages('a', 20).slice(5).map((r) => r.payload)
    expect(added).toMatchObject([{ text: 'Reading the first file.' }, { text: 'Reading the second file.' }, { callId: 'c2' }, { text: 'Reading the third file.' }, { text: 'All read.' }])
  })
})

describe.each([
  ['a message', 'Only the first one', true],
  ['a message with the words of the ask', 'Fix the test', true],
  ['a message, its rows of the agent stored without an id', 'Only the first one', false],
  ['a message with the words of the ask, its rows of the agent stored without an id', 'Fix the test', false],
])('catching up on a turn that was cut after it took in %s (#2792)', (_, words, named) => {
  const { files, paths } = realOs()
  const join = paths.path.join
  const CONVERSATION = '7a1d2c3e-0000-4000-8000-000000002358'
  const RECORDED = join(import.meta.dirname, '../adapters/claude/transcripts/claude-code-2.1.358/mid-turn.jsonl')
  let root = ''
  beforeEach(async () => {
    root = tempRoot('cc-claude-mid-turn-')
    const folder = join(root, 'projects', '-p')
    files.mkdirSync(folder, { recursive: true })
    files.writeFileSync(join(folder, `${CONVERSATION}.jsonl`), files.readFileSync(RECORDED, 'utf8').replaceAll('Only the first one', words))
    vi.stubEnv('CLAUDE_CONFIG_DIR', root)
    history = await readClaudeHistory(CONVERSATION, '/p', 100)
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
  })
  afterEach(() => removeTree(root))

  const shown = (): string[] =>
    store.messages.loadMessages('a', 50).map(({ kind, role, payload }) => (kind === 'text' ? `${role}: ${(payload as { text: string }).text}` : kind))
  const TURN = ['user: Fix the test', 'assistant: Running it first.', 'tool_call', 'tool_result', `user: ${words}`, 'assistant: Fixed the first one.']
  const [ask, text, call, result, message, answer] = TURN.keys()

  it.each([
    ['right after the message', [ask, text, call, result, message]],
    ['with the message stored before the text and the call it waited for', [ask, message, text, call, result]],
    ['with the message stored first, before the call had its result', [ask, message, text, call]],
    ['with the message stored last, before the call had its result', [ask, text, call, message]],
    ['with only the ask and the message stored', [ask, message]],
    ['once the message was answered', [ask, text, call, result, message, answer]],
    ['before anything of it was stored', []],
  ])('shows the message once, and its answer, when cut %s', async (_cut, held) => {
    const m = storedSession({ tool: 'claude', externalId: CONVERSATION })
    store.messages.appendMessages(
      held.map((line, i) => {
        const h = history[line!]!
        const at = { sessionId: 'a', seq: i + 1, ts: 1 }
        return h.role === 'system' ? { ...at, role: h.role, kind: recordedRowKind(h.event)!, payload: h.event } : { ...at, role: h.role, kind: 'text', payload: { text: h.text, ...(h.role === 'user' ? { inputId: h.id } : named ? { messageId: h.id } : {}) } }
      }),
    )
    listed = [row(CONVERSATION)]
    const h = host()
    await externals(h).syncImportedHistory(m, h.adapters.get('claude')!)
    expect(shown()).toEqual([...new Set([...held, ...TURN.keys()])].map((line) => TURN[line!]))
  })
})

describe('catching up by the ids of the lines (#3419)', () => {
  const mine = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-ce47a1ce47a1`
  const said = (role: 'user' | 'assistant', text: string, id?: string): HistoryMessage => ({ role, text, id })
  const text = (role: 'user' | 'assistant', words: string, id?: string) => ({ role, words, id })
  let sessions = 0
  const event = (kind: 'marker' | 'tool_call' | 'reasoning', e: object) => ({ role: 'system' as const, kind, e })
  const caughtUp = async (rows: (ReturnType<typeof text> | ReturnType<typeof event>)[], record: HistoryMessage[]) => {
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
    const id = `s${++sessions}`
    const m = storedSession({ id, tool: 'claude' })
    store.messages.appendMessages(rows.map((r, i) => r.role === 'system' ? { sessionId: id, seq: i + 1, ts: 1, role: r.role, kind: r.kind, payload: r.e } : ({ sessionId: id, seq: i + 1, ts: 1, role: r.role, kind: 'text' as const, payload: { text: r.words, ...(r.role === 'user' ? { inputId: r.id } : { messageId: r.id }) } })))
    listed = [row('x1')]
    history = record
    const h = host()
    await externals(h).syncImportedHistory(m, h.adapters.get('claude')!)
    return store.messages.loadMessages(id, -1).slice(rows.length).map((r) => (r.payload as { text: string }).text)
  }

  it('goes on after the text we hold, also when the same words come again later', async () => {
    const record = [said('user', 'ask', mine(1)), said('assistant', 'done', 'm1'), said('user', 'and the next', 'u2'), said('assistant', 'done', 'm2'), said('user', 'thanks', 'u3')]
    expect(await caughtUp([text('user', 'ask', mine(1)), text('assistant', 'done', 'm1')], record)).toEqual(['and the next', 'done', 'thanks'])
  })

  it('adds no second time a message sent during a turn that the record has after the text we hold last', async () => {
    const record = [said('user', 'ask', mine(1)), said('assistant', 'on it', 'm1'), said('user', 'also this', mine(2)), said('assistant', 'both done', 'm2')]
    expect(await caughtUp([text('user', 'ask', mine(1)), text('user', 'also this', mine(2)), text('assistant', 'on it', 'm1')], record)).toEqual(['both done'])
  })

  describe('when the record begins at a compaction that ran outside, as Claude Code’s does', () => {
    const compacted: HistoryMessage = { role: 'system', event: { type: 'compaction', sessionId: '', id: 'c1', failed: false } }
    const record = [compacted, said('assistant', 'done', 'm8'), said('user', 'ok', 'u9'), said('assistant', 'done', 'm9')]

    it('adds all of it after a text it no longer holds, whatever words come again', async () => {
      expect(await caughtUp([text('user', 'ok', mine(1)), text('assistant', 'done', 'm1')], record)).toEqual([undefined, 'done', 'ok', 'done'])
    })

    it('goes on after a text it still holds, or by words after a row without an id', async () => {
      expect(await caughtUp([text('user', 'ok', mine(1)), text('assistant', 'done', 'm8')], record)).toEqual(['ok', 'done'])
      expect(await caughtUp([text('user', 'ask', mine(1)), text('assistant', 'done')], record)).toEqual([])
    })
  })

  describe('after a line of ours that the record does not hold', () => {
    const compaction = (id?: string) => ({ type: 'compaction' as const, sessionId: '', id, failed: false })
    const compacted: HistoryMessage = { role: 'system', event: compaction('c1') }
    const outside = [said('user', 'and the next', 'u9'), said('assistant', 'done', 'm9')]
    const long = Array.from({ length: 350 }, (_, n) => [['user', `ask ${n}`, `u-${n}`], ['assistant', 'done', `m-${n}`]] as const).flat()

    it.each([['a reply that was cut', 'cut-off'], ['a line Centralu wrote', 'centralu-notice-1']])('goes on after the last text both hold, in a long conversation since its compaction: %s', async (_, id) => {
      const rows = [event('marker', compaction('c1')), ...long.map(([role, words, id]) => text(role, words, id)), text('assistant', 'done', id)]
      const record = [compacted, ...long.map(([role, words, id]) => said(role, words, id))]
      expect(await caughtUp(rows, record)).toEqual([])
      expect(await caughtUp(rows, [...record, ...outside])).toEqual(['and the next', 'done'])
    })

    it('goes on after the compaction the record begins with when it is the last line we hold', async () => {
      expect(await caughtUp([text('user', 'ask', mine(1)), text('assistant', 'answer', 'm1'), event('marker', compaction('c1'))], [compacted, ...outside])).toEqual(['and the next', 'done'])
    })

    it('adds none of the lines again that were stored without an id', async () => {
      const rows = [event('marker', compaction()), text('user', 'old ask'), text('assistant', 'old answer'), text('user', 'go on', mine(1)), text('assistant', 'I am', 'cut-off')]
      const record = [compacted, said('user', 'old ask', 'u1'), said('assistant', 'old answer', 'm1'), said('user', 'go on', mine(1)), ...outside]
      expect(await caughtUp(rows, record)).toEqual([])
      expect(await caughtUp(rows, record.filter((h) => h.role === 'system' || h.text !== 'go on'))).toEqual([])
    })

    it('goes by words after a text of Grok that an older Centralu gave an id of its own', async () => {
      const record = [said('assistant', 'first', 'm1'), said('user', 'go on'), said('assistant', 'second', 'm2'), ...outside]
      expect(await caughtUp([text('assistant', 'first', 'm1'), text('user', 'go on', mine(1)), text('assistant', 'second', 'acp-1a2b-0')], record)).toEqual(['and the next', 'done'])
    })
  })

  it('goes on after a message of the person when no text of the agent is held', async () => {
    const before = [said('user', 'first', mine(1)), said('assistant', 'said before', 'm1')]
    const after = [said('user', 'and the next', 'u9'), said('assistant', 'done', 'm9')]
    expect(await caughtUp([text('user', 'ask', mine(2))], [...before, said('user', 'ask', mine(2)), ...after])).toEqual(['and the next', 'done'])
    const calls = Array.from({ length: 620 }, (_, n) => event('tool_call', { type: 'tool_call', callId: `c${n}` }))
    expect(await caughtUp([text('user', 'first', mine(1)), text('assistant', 'said before', 'm1'), text('user', 'ask', mine(2)), ...calls], [...before, said('user', 'ask', mine(2)), ...after])).toEqual(['and the next', 'done'])
  })

  it('finds a row an older Centralu stored joined by the last of its lines, but only when its words stand nowhere', async () => {
    const outside = [said('user', 'and the next', 'u9'), said('assistant', 'work 3.', 'm9')]
    expect(await caughtUp([text('user', 'ask'), text('assistant', 'work 2. work 3.')], [said('user', 'ask'), said('assistant', 'work 2.', 'm1'), said('assistant', 'work 3.', 'm2'), said('user', 'and the next', 'u9'), said('assistant', 'done', 'm9')])).toEqual(['and the next', 'done'])
    expect(await caughtUp([text('user', 'ask'), text('assistant', 'work 2. work 3.')], [said('user', 'ask'), said('assistant', 'work 2. work 3.', 'm2'), ...outside])).toEqual(['and the next', 'work 3.'])
  })

  it('adds no error of a turn of ours that is shown as a notice, but one from outside', async () => {
    const failed = (n: number) => [text('user', `ask ${n}`, mine(n)), event('marker', { type: n === 1 ? 'notice' : 'error', messageId: `e${n}` })]
    const record = [1, 2, 3].flatMap((n) => [said('user', `ask ${n}`, mine(n)), said('assistant', 'API Error: 529', `e${n}`)])
    const rows = [text('user', 'hi', mine(4)), text('assistant', 'hello', 'm1'), ...failed(1), ...failed(2), ...failed(3)]
    const all = [said('user', 'hi', mine(4)), said('assistant', 'hello', 'm1'), ...record]
    expect(await caughtUp(rows, all)).toEqual([])
    expect(await caughtUp(rows, [...all, said('user', 'again', 'u9'), said('assistant', 'API Error: 529', 'e9')])).toEqual(['again', 'API Error: 529'])
  })

  it('adds the answer of which only the thinking is held, though both have one id', async () => {
    const thinking = event('reasoning', { text: 'hm', messageId: 'm1' })
    expect(await caughtUp([text('user', 'ask', mine(1)), thinking], [said('user', 'ask', mine(1)), said('assistant', 'the answer', 'm1'), said('user', 'thanks', 'u2')])).toEqual(['the answer', 'thanks'])
  })

  it('goes on after the line Claude Code wrote itself, which an older Centralu stored, and does not add it again', async () => {
    const standIn: HistoryMessage = { role: 'assistant', text: 'No response requested.', standIn: true }
    const record = [said('user', 'ask', 'u1'), said('assistant', 'answer', 'm1'), standIn, said('user', 'and the next', 'u2'), standIn, said('assistant', 'done', 'm2')]
    expect(await caughtUp([text('user', 'ask'), text('assistant', 'answer'), text('assistant', 'No response requested.')], record.slice(0, 4))).toEqual(['and the next'])
    expect(await caughtUp([text('user', 'ask', 'u1'), text('assistant', 'answer', 'm1')], record)).toEqual(['and the next', 'done'])
    expect(await caughtUp([event('marker', { type: 'notice', text: 'mail' })], [said('user', 'mail', mine(1)), ...record.slice(1)])).toEqual(['answer', 'and the next', 'done'])
  })

  it('goes on after the last text both hold when the words of our last message stand nowhere after it', async () => {
    const record = [said('user', 'go'), said('user', 'typed'), said('assistant', 'done', 'm1'), said('user', 'outside')]
    expect(await caughtUp([text('user', 'go', mine(1)), text('user', 'typed'), text('assistant', 'done', 'm1'), text('user', 'go', mine(2))], record)).toEqual(['outside'])
  })

  it('finds a joined row also when calls follow it, and does not take a compaction for new when only the person is held', async () => {
    const call: HistoryMessage = { role: 'system', event: { type: 'tool_call', sessionId: '', callId: 'k1', summary: { tool: 'Read', title: 'x', readOnly: true, paths: [] } } }
    expect(await caughtUp([text('assistant', 'one.two.')], [said('assistant', 'one.', 'm1'), said('assistant', 'two.', 'm2'), said('user', 'outside'), call])).toEqual(['outside', undefined])
    const compacted: HistoryMessage = { role: 'system', event: { type: 'compaction', sessionId: '', id: 'c1', failed: false } }
    expect(await caughtUp([text('user', 'ask', mine(1))], [compacted, said('user', 'ask'), said('assistant', 'answer', 'm1')])).toEqual(['answer'])
  })

  it('goes on after the next line it knows when the record gives the words of the row before otherwise', async () => {
    const record = [said('user', 'one', 'u1'), said('user', 'two', 'u2'), said('user', 'go on', mine(3)), said('assistant', 'more', 'm3')]
    expect(await caughtUp([text('user', 'onetwo'), text('user', 'go on', mine(3))], record)).toEqual(['more'])
  })
})

describe('catching up on 1,000 conversations cut at any point, half of their texts repeating, a third with a reply that never got into the record', () => {
  type Line = { who: 'here' | 'typed' | 'agent' | 'event'; h: HistoryMessage; joined?: boolean }
  const NAMED = { claude: { sent: true, typed: true, compaction: true }, codex: { sent: true, typed: true, compaction: true }, opencode: { sent: false, typed: true, compaction: null }, grok: { sent: false, typed: false, compaction: true }, antigravity: { sent: false, typed: false, compaction: null } }
  const LOSING = { claude: { byWordsAlone: [25, 25, 25, 26], now: [2, 8, 11, 27] }, codex: { byWordsAlone: [25, 25, 25, 26], now: [0, 7, 4, 23] }, opencode: { byWordsAlone: [32, 32, 32, 33], now: [9, 10, 12, 29] }, grok: { byWordsAlone: [26, 26, 26, 26], now: [3, 3, 8, 23] }, antigravity: { byWordsAlone: [27, 27, 27, 30], now: [5, 6, 9, 25] } }
  const ROWS = ['all with an id', 'the older ones without', 'some without', 'all without'] as const
  const REPEATING = ['ok', 'go on', 'done', 'yes']

  const conversation = (seed: number, vendor: (typeof NAMED)[keyof typeof NAMED], rows: (typeof ROWS)[number]) => {
    let x = seed
    const below = (n: number): number => {
      x = (x + 0x6d2b79f5) | 0
      let t = Math.imul(x ^ (x >>> 15), 1 | x)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const record: Line[] = []
    const says = (who: 'here' | 'typed' | 'agent', joined = false) => {
      const n = record.length
      const id = who === 'agent' ? `m${n}` : who === 'here' && vendor.sent ? `${String(n).padStart(8, '0')}-0000-4000-8000-ce47a1ce47a1` : vendor.typed ? `u${n}` : undefined
      record.push({ who, joined, h: { role: who === 'agent' ? 'assistant' : 'user', text: below(2) ? REPEATING[below(4)]! : `${who} ${n}`, id } })
    }
    const event = (e: object) => record.push({ who: 'event', h: { role: 'system', event: { sessionId: '', ...e } as Extract<HistoryMessage, { role: 'system' }>['event'] } })
    const calls = () => {
      for (let left = below(3); left > 0; left--) {
        const callId = `c${record.length}`
        event({ type: 'tool_call', callId, summary: { tool: 'Read', title: 'x', paths: [] } })
        event({ type: 'tool_result', callId, ok: true, summary: '' })
      }
    }
    const turns = (count: number, here: boolean) => {
      for (; count > 0; count--) {
        const who = here && below(3) ? 'here' : 'typed'
        says(who)
        if (!below(8)) continue
        if (below(4)) says('agent')
        calls()
        if (!below(4)) says(who, true)
        if (vendor.compaction !== null && !below(6)) event({ type: 'compaction', id: `k${record.length}`, failed: false })
        if (below(4)) says('agent')
      }
    }
    turns(1 + below(4), true)
    const cut = record.length - (below(2) ? below(Math.min(4, record.length)) : 0)
    turns(1 + below(3), false)
    const held = record.filter((l, i) => i < cut || l.who === 'here')
    for (let i = 2; i < held.length; i++) if (held[i]!.who === 'here' && held[i]!.joined && below(2)) held.splice(i - 1, 2, held[i]!, held[i - 1]!)
    const older = below(held.length + 1)
    const stored = held.map(({ who, h }, i): StoredMessage => {
      const bare = rows === 'all without' || (rows === 'the older ones without' && i < older) || (rows === 'some without' && !below(3))
      const at = { sessionId: 'a', seq: i + 1, ts: 1, role: h.role }
      if (h.role === 'system') return { ...at, kind: recordedRowKind(h.event)!, payload: bare && h.event.type === 'compaction' ? { ...h.event, id: undefined } : h.event }
      const named = who === 'agent' ? { messageId: h.id } : { inputId: who === 'here' && !vendor.sent ? `${String(i).padStart(8, '9')}-0000-4000-8000-ce47a1ce47a1` : h.id }
      return { ...at, kind: 'text', payload: { text: h.text, ...(bare && who !== 'here' ? {} : named) } }
    })
    if (seed % 3 === 0) stored.push({ sessionId: 'a', seq: stored.length + 1, ts: 1, role: 'assistant', kind: 'text', payload: { text: seed % 2 && rows !== 'all without' ? 'done' : 'I was', messageId: 'cut-off' } })
    return { record: record.map((l) => l.h), stored, missing: record.filter((l) => !held.includes(l)).map((l) => l.h) }
  }

  const eventLabel = (e: { type: string; callId?: string }) => (e.callId === undefined ? e.type : `${e.type} ${e.callId}`)
  const labelOf = (h: HistoryMessage) => (h.role === 'system' ? eventLabel(h.event) : `${h.role} ${h.text}`)
  const labelOfRow = (r: StoredMessage) => (r.kind === 'text' ? `${r.role} ${(r.payload as { text: string }).text}` : eventLabel(r.payload as { type: string; callId?: string }))

  it.each(Object.entries(NAMED).map(([tool, vendor], at) => ({ tool, vendor, at, ...LOSING[tool as keyof typeof NAMED] })))('$tool: no line twice, and of 50 the ones that lose a line are $now (by words alone: $byWordsAlone)', async ({ vendor, at, byWordsAlone, now }) => {
    store.projects.addProject({ id: 'p1', path: '/p', name: 'p1' })
    const h = host()
    const losing: number[] = []
    for (const rows of ROWS) {
      let losingHere = 0
      for (let n = 0; n < 50; n++) {
        const c = conversation(at * 1000 + n, vendor, rows)
        const id = `${rows} ${n}`
        const m = storedSession({ id, tool: 'claude' })
        store.messages.appendMessages(c.stored.map((r) => ({ ...r, sessionId: id })))
        listed = [row('x1')]
        history = c.record
        await externals(h).syncImportedHistory(m, h.adapters.get('claude')!)
        const missing = c.missing.map(labelOf)
        const twice = store.messages.loadMessages(id, 500).slice(c.stored.length).map(labelOfRow).filter((l) => {
          const place = missing.indexOf(l)
          if (place >= 0) missing.splice(place, 1)
          return place < 0
        })
        expect(twice, id).toEqual(rows === 'all with an id' ? [] : twice.filter((l) => l === 'compaction').slice(0, 1))
        if (missing.length > 0) losingHere++
      }
      losing.push(losingHere)
    }
    expect(losing).toEqual(now)
    for (const kind of [0, 1, 2]) expect(losing[kind]).toBeLessThan(byWordsAlone[kind]!)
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
