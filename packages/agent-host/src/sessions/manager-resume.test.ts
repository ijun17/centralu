import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AdapterCapabilities, NormalizedEvent, StoredMessage, ToolName } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
import { RETRY_NOTE, UPDATE_CONTINUE_TEXT } from '../adapters/input-receipts.js'
import type { AgentAdapter, CreateSessionOpts, EventSink, HistoryEvent, HistoryMessage } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { freshStartKey } from './session-facts.js'
import { CwdFiledAdapter, FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let mgr: TestHost
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, mgr, events, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir()) as Promise<{ id: string; path: string }>

describe('loading past sessions', () => {
  class ListingAdapter extends FakeAdapter {
    override readonly capabilities: AdapterCapabilities = {
      verbosities: [], exclusiveWriter: false,
    }
    listed: { cwd: string; limit: number } | null = null
    read: { externalId: string; cwd: string } | null = null
    fail: Error | null = null
    async listExternalSessions(cwd: string, limit: number) {
      this.listed = { cwd, limit }
      if (this.fail) throw this.fail
      return [{ externalId: 'ext-past', title: 'Work from yesterday', updatedAt: 111, branch: 'main' }]
    }
    async readExternalHistory(externalId: string, cwd: string) {
      this.read = { externalId, cwd }
      if (this.fail) throw this.fail
      return [
        { role: 'user' as const, text: 'fix the test' },
        { role: 'assistant' as const, text: 'Fixed it.' },
      ]
    }
  }

  const withListing = () => {
    const a = new ListingAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { a, m, rpc: createRpcHandler(m, adapters) }
  }

  it('gives a list of past sessions the tool has on file', async () => {
    const { a, m, rpc: call } = withListing()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const res = await m.externals.listExternalSessions(p.id, 'claude', 30)
    expect(res.supported).toBe(true)
    expect(a.listed).toEqual({ cwd: tmpdir(), limit: 30 })
    expect(res.sessions).toEqual([
      { externalId: 'ext-past', tool: 'claude', title: 'Work from yesterday', updatedAt: 111, createdAt: null, branch: 'main', imported: false, importedAs: null },
    ])
  })

  it('failing to fetch the list gives a reason instead of throwing — creating a new session must still work', async () => {
    const { a, m, rpc: call } = withListing()
    a.fail = new Error('codex needs an update')
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const res = await m.externals.listExternalSessions(p.id, 'claude', 30)
    expect(res).toMatchObject({ supported: false, reason: 'codex needs an update', sessions: [] })
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    expect(s.id).toBeTruthy()
  })

  it('an unsupported adapter answers with supported=false', async () => {
    const p = await addProject()
    const res = await mgr.externals.listExternalSessions(p.id, 'claude', 30)
    expect(res.supported).toBe(false)
    expect(res.sessions).toEqual([])
  })

  it('loading restores the past conversation into the record', async () => {
    const { a, m, rpc: call } = withListing()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude',
      resumeExternalId: 'ext-past', importHistory: true,
    })) as { id: string; name: string; lastSeq: number }

    expect(a.read).toEqual({ externalId: 'ext-past', cwd: tmpdir() })
    const msgs = (await call('messages.load', { sessionId: s.id, limit: 100 })) as { role: string; payload: { text: string } }[]
    expect(msgs.map((x) => [x.role, x.payload.text])).toEqual([
      ['user', 'fix the test'],
      ['assistant', 'Fixed it.'],
    ])
    const after = m.table.listSessions().find((x) => x.id === s.id)!
    expect(after.lastSeq).toBe(2)
    expect(after.name).toBe('fix the test')
  })

  it('a loaded session is also marked imported in the list — so the same conversation is not opened twice', async () => {
    const { m, rpc: call } = withListing()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-past', importHistory: true,
    })
    const res = await m.externals.listExternalSessions(p.id, 'claude', 30)
    expect(res.sessions[0]!.imported).toBe(true)
  })

  describe('when the session switches its tool while the past conversation loads (#2999)', () => {
    class NewTool extends FakeAdapter {
      override readonly tool: ToolName = 'codex'
      resumed: (string | undefined)[] = []
      override async createSession(opts: CreateSessionOpts, emit: EventSink) {
        this.resumed.push(opts.resumeExternalId)
        const h = await super.createSession(opts, emit)
        h.externalId = 'codex-1'
        return h
      }
    }

    async function switchedWhileLoading(before: (m: TestHost, id: string) => Promise<unknown> = async () => {}, more: object = {}) {
      const a = new ListingAdapter()
      const codex = new NewTool()
      const adapters = new Map<ToolName, AgentAdapter>([['claude', a], ['codex', codex]])
      const m = testHost(store, adapters, (e) => events.push(e))
      wireHostMail(m, store)
      const call = createRpcHandler(m, adapters)
      const read = a.readExternalHistory.bind(a)
      a.readExternalHistory = async (externalId, cwd) => {
        const id = m.table.listSessions()[0]!.id
        await m.processes.switchTool(id, 'codex')
        await before(m, id)
        return read(externalId, cwd)
      }
      const p = (await trustedProject(call, tmpdir())) as { id: string }
      const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-past', importHistory: true, ...more })) as { id: string }
      return { a, codex, m, id: s.id }
    }

    it('keeps the new tool, which starts a conversation of its own below the loaded one', async () => {
      const { codex, m, id } = await switchedWhileLoading()
      expect(store.sessions.listSessions().find((x) => x.id === id)).toMatchObject({ tool: 'codex', externalId: null, importedFrom: null })
      expect(store.messages.loadMessages(id, 10)).toHaveLength(2)
      expect(await m.processes.resumeSession(id)).toMatchObject({ resumed: true })
      expect(codex.resumed).toEqual([undefined])
    })

    it('starts afresh as well when it is back on the first tool before the load ends', async () => {
      const { a, m, id } = await switchedWhileLoading((m, id) => m.processes.switchTool(id, 'claude'))
      expect(store.sessions.listSessions().find((x) => x.id === id)).toMatchObject({ tool: 'claude', externalId: null, importedFrom: null })
      expect(await m.processes.resumeSession(id)).toMatchObject({ resumed: true })
      expect(a.lastOpts?.resumeExternalId).toBeUndefined()
    })

    it('gives its first message to the new tool', async () => {
      const { a, codex } = await switchedWhileLoading(undefined, { initialPrompt: 'go on' })
      await vi.waitFor(() => expect(codex.last?.sent).toEqual(['[Centralu] Notice: go on']))
      expect(a.last!.sent).toEqual([])
    })

    it('leaves the conversation the new tool already began', async () => {
      const { m, id } = await switchedWhileLoading((m, id) => m.processes.resumeSession(id))
      expect(m.table.sessionInfo(id)).toMatchObject({ tool: 'codex', externalId: 'codex-1' })
      expect(store.sessions.listSessions().find((x) => x.id === id)?.externalId).toBe('codex-1')
    })
  })

  it('the session still comes alive even if the history cannot be read — there is no reason to block the conversation too', async () => {
    const { a, m, rpc: call } = withListing()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const created = call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-past', importHistory: true,
    })
    a.fail = new Error('Could not read the transcript')
    const s = (await created) as { id: string }
    expect(m.table.isLive(s.id)).toBe(true)
  })
})

describe('a record unchanged outside is not read again', () => {
  class SyncAdapter extends FakeAdapter {
    updatedAt = 100
    reads = 0
    lists = 0
    async listExternalSessions() {
      this.lists++
      return [{ externalId: 'ext-1', title: 'Work from yesterday', updatedAt: this.updatedAt }]
    }
    async readExternalHistory() {
      this.reads++
      return [{ role: 'user' as const, text: 'something said outside' }]
    }
  }
  class BlindAdapter extends FakeAdapter {
    reads = 0
    async readExternalHistory() {
      this.reads++
      return [{ role: 'user' as const, text: 'something said outside' }]
    }
  }

  const relaunch = (a: AgentAdapter) => {
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { m, call: createRpcHandler(m, adapters) }
  }

  const sleepingSession = async (a: AgentAdapter) => {
    const { m, call } = relaunch(a)
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }
    await m.tenure.disposeAll()
    return s.id
  }

  it('does not read on the second wake-up — and does not re-ask for the list either', async () => {
    const a = new SyncAdapter()
    const id = await sleepingSession(a)

    const first = relaunch(a)
    await first.call('agents.send', { sessionId: id, text: 'continue' })
    expect(a.reads).toBe(1)
    expect(a.lists).toBe(1)

    await first.m.tenure.disposeAll()
    const second = relaunch(a)
    await second.call('agents.send', { sessionId: id, text: 'once more' })
    expect(a.reads).toBe(1)
  })

  it('reads when the conversation continued outside — saving effort must not mean missing it', async () => {
    const a = new SyncAdapter()
    const id = await sleepingSession(a)

    const first = relaunch(a)
    await first.call('agents.send', { sessionId: id, text: 'continue' })
    expect(a.reads).toBe(1)

    await first.m.tenure.disposeAll()
    a.updatedAt = 200
    const second = relaunch(a)
    await second.call('agents.send', { sessionId: id, text: 'once more' })
    expect(a.reads).toBe(2)
  })

  it('a tool whose timestamp is unknown still reads every time, as before', async () => {
    const a = new BlindAdapter()
    const id = await sleepingSession(a)

    const first = relaunch(a)
    await first.call('agents.send', { sessionId: id, text: 'continue' })
    await first.m.tenure.disposeAll()
    const second = relaunch(a)
    await second.call('agents.send', { sessionId: id, text: 'once more' })

    expect(a.reads).toBe(2)
  })

  class LockingAdapter extends SyncAdapter {
    override readonly capabilities: AdapterCapabilities = {
      verbosities: [], exclusiveWriter: true,
    }
  }

  it('a locking tool does not re-read because of an in-app conversation — the release marker covers it', async () => {
    const a = new LockingAdapter()
    const first = relaunch(a)
    const p = (await trustedProject(first.call, tmpdir())) as { id: string }
    const s = (await first.call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }
    await first.call('agents.send', { sessionId: s.id, text: 'do the work' })
    a.last!.finishTurn()
    a.updatedAt = Date.now() - 1000
    await first.m.tenure.disposeAll()

    const second = relaunch(a)
    await second.call('agents.send', { sessionId: s.id, text: 'continue' })
    expect(a.reads).toBe(0)
  })

  it('a locking tool still reads if something is written outside after release — the marker is laziness, not earmuffs', async () => {
    const a = new LockingAdapter()
    const first = relaunch(a)
    const p = (await trustedProject(first.call, tmpdir())) as { id: string }
    const s = (await first.call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }
    await first.m.tenure.disposeAll()

    a.updatedAt = Date.now() + 60_000
    const second = relaunch(a)
    await second.call('agents.send', { sessionId: s.id, text: 'continue' })
    expect(a.reads).toBe(1)
  })

  it('a tool without a lock gets no marker stamped — something written outside while it was alive must not disappear', async () => {
    const a = new SyncAdapter()
    const first = relaunch(a)
    const p = (await trustedProject(first.call, tmpdir())) as { id: string }
    const s = (await first.call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }
    a.updatedAt = Date.now() - 1000
    await first.m.tenure.disposeAll()

    const second = relaunch(a)
    await second.call('agents.send', { sessionId: s.id, text: 'continue' })
    expect(a.reads).toBe(1)
  })
})

describe('a line written while its reading was owed comes back at a later wake (#2792)', () => {
  class Lines extends FakeAdapter {
    override readonly capabilities: AdapterCapabilities = { verbosities: [], exclusiveWriter: true }
    updatedAt = 1
    reads = 0
    fail = false
    lines = ['do the work']
    async listExternalSessions() { return [{ externalId: 'ext-1', title: 'w', updatedAt: this.updatedAt }] }
    async readExternalHistory() {
      this.reads++
      if (this.fail) throw new Error('busy')
      return this.lines.map((text, i) => ({ role: i === 0 ? 'user' as const : 'assistant' as const, text, id: `l${i}` }))
    }
  }
  const relaunch = (a: AgentAdapter) => {
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { m, call: createRpcHandler(m, adapters) }
  }
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.useRealTimers())
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
  const held = (id: string) => store.messages.loadMessages(id, 50).map((r) => (r.payload as { text?: string }).text)
  const begin = async (a: Lines) => {
    const h = relaunch(a)
    const p = (await trustedProject(h.call, tmpdir())) as { id: string }
    const s = (await h.call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    return { h, id: s.id }
  }
  it('the host quits in a turn, soon after a rest', async () => {
    const a = new Lines()
    const { h, id } = await begin(a)
    await h.call('agents.send', { sessionId: id, text: 'do the work' })
    a.last!.finishTurn()
    expect(await h.m.processes.sleepSession(id)).toBe(true)
    await h.call('agents.send', { sessionId: id, text: 'go on' })
    a.lines.push('go on', 'the last words')
    a.updatedAt = Date.now()
    await h.m.tenure.disposeAll()
    const two = relaunch(a)
    await two.call('agents.send', { sessionId: id, text: 'continue' })
    expect(held(id)).toContain('the last words')
  })
  it('a terminal wrote right after another wake listed the folder', async () => {
    const a = new Lines()
    const { h, id } = await begin(a)
    await h.call('agents.send', { sessionId: id, text: 'do the work' })
    a.last!.finishTurn()
    await h.m.processes.sleepSession(id)
    await h.m.processes.resumeSession(id)
    expect(await h.m.processes.sleepSession(id)).toBe(true)
    a.lines.push('the last words')
    later(5_000)
    a.updatedAt = Date.now()
    later(5_000)
    await h.m.processes.resumeSession(id)
    expect(await h.m.processes.sleepSession(id)).toBe(true)
    const two = relaunch(a)
    await two.m.processes.resumeSession(id)
    expect(held(id)).toContain('the last words')
  })
  it('a wake could not read the transcript, and the session rested after it', async () => {
    const a = new Lines()
    const { h, id } = await begin(a)
    await h.call('agents.send', { sessionId: id, text: 'do the work' })
    a.last!.finishTurn()
    expect(await h.m.processes.sleepSession(id)).toBe(true)
    later(60_000)
    a.lines.push('the last words')
    a.updatedAt = Date.now()
    later(60_000)
    a.fail = true
    await h.m.processes.resumeSession(id)
    expect(a.reads).toBe(1)
    expect(await h.m.processes.sleepSession(id)).toBe(true)
    a.fail = false
    const two = relaunch(a)
    await two.m.processes.resumeSession(id)
    expect(held(id)).toContain('the last words')
  })
  it('a turn ended in an error, and the host quit', async () => {
    const a = new Lines()
    const { h, id } = await begin(a)
    await h.call('agents.send', { sessionId: id, text: 'do the work' })
    a.last!.emitEvent({ type: 'error', sessionId: id, error: { code: 'internal', message: 'broken', retryable: true } })
    a.lines.push('the last words')
    a.updatedAt = Date.now()
    await h.m.tenure.disposeAll()
    const two = relaunch(a)
    await two.m.processes.resumeSession(id)
    expect(held(id)).toContain('the last words')
  })
  it('a terminal wrote while the host still waited for others to end', async () => {
    const a = new Lines()
    const { h, id } = await begin(a)
    await h.call('agents.send', { sessionId: id, text: 'do the work' })
    a.last!.finishTurn()
    Object.assign(a, {
      settle: async () => {
        later(2_000)
        a.lines.push('the last words')
        a.updatedAt = Date.now()
        later(1_000)
      },
    })
    await h.m.tenure.disposeAll()
    const two = relaunch(a)
    await two.m.processes.resumeSession(id)
    expect(held(id)).toContain('the last words')
  })
  it('an import failed, and the session rested after it', async () => {
    const a = new Lines()
    a.fail = true
    a.updatedAt = Date.now()
    const h = relaunch(a)
    const p = (await trustedProject(h.call, tmpdir())) as { id: string }
    const s = (await h.call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true })) as { id: string }
    later(60_000)
    expect(await h.m.processes.sleepSession(s.id)).toBe(true)
    a.fail = false
    await h.m.processes.resumeSession(s.id)
    expect(held(s.id)).toContain('do the work')
  })
})

describe('a deleted session can be recovered from the past-conversations list', () => {
  class ListingAdapter2 extends FakeAdapter {
    override readonly capabilities: AdapterCapabilities = {
      verbosities: [], exclusiveWriter: false,
    }
    async listExternalSessions() {
      return [{ externalId: 'ext-past', title: 'Work from yesterday', updatedAt: 111 }]
    }
    async readExternalHistory() {
      return [{ role: 'user' as const, text: 'Work from yesterday' }]
    }
  }

  it('is shown as "already imported" while in the list, and can be pulled in again once deleted', async () => {
    const a = new ListingAdapter2()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const p = (await trustedProject(call, tmpdir())) as { id: string }

    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude',
      resumeExternalId: 'ext-past', importHistory: true,
    })) as { id: string }

    const listed = (await m.externals.listExternalSessions(p.id, 'claude', 30)).sessions[0]!
    expect(listed.imported).toBe(true)
    expect(listed.importedAs).toBe(s.id)

    await m.archive.trash.trashSession(s.id)

    expect((await m.externals.listExternalSessions(p.id, 'claude', 30)).sessions[0]!.imported).toBe(false)
  })
})

describe('when the tool cannot find the conversation', () => {
  class GoneAdapter extends FakeAdapter {
    override readonly capabilities: AdapterCapabilities = {
      verbosities: [], exclusiveWriter: false,
    }
    gone = false
    async listExternalSessions(_cwd: string) {
      return [{ externalId: 'ext-1', title: 'ext-1', updatedAt: 1 }]
    }
    override async createSession(opts: CreateSessionOpts, emit: EventSink) {
      if (this.gone && opts.resumeExternalId) throw Object.assign(new Error('Fake has no record of this conversation'), { code: 'conversation_gone' })
      return super.createSession(opts, emit)
    }
  }

  const setup = () => {
    const a = new GoneAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { a, m, call: createRpcHandler(m, adapters) }
  }

  it('wakes a session in the Assistant’s renamed folder there, and also looks under the folder before the rename for what to catch up (#2532)', async () => {
    const data = mkdtempSync(join(tmpdir(), 'cc-moved-'))
    vi.stubEnv('CC_DATA_DIR', data)
    try {
      const { a, m, call } = setup()
      const [before, now] = [join(data, 'orchestrator-agents', 'child'), join(data, 'assistant-agents', 'child')]
      mkdirSync(now, { recursive: true })
      const asked: string[] = []
      a.listExternalSessions = async (cwd) => (asked.push(cwd), [])
      Object.assign(a, { readExternalHistory: async () => [] })
      const p = (await trustedProject(call, tmpdir())) as { id: string }
      const s = await m.starts.createSession({ projectId: p.id, cwd: now, tool: 'claude' })
      await m.processes.sleepSession(s.id)
      const r = await m.processes.resumeSession(s.id)
      expect(r.resumed).toBe(true)
      expect(asked).toEqual([now, before])
      expect(a.lastCwd).toBe(now)
    } finally {
      vi.unstubAllEnvs()
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('says only that it was not found — never that it was deleted', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    store.messages.appendMessages([{ sessionId: s.id, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 1 }])
    await m.processes.sleepSession(s.id)

    a.gone = true
    const r = await m.processes.resumeSession(s.id)

    expect(r.resumed).toBe(false)
    expect(r.reason).toMatch(/has no record of this conversation/)
    expect(r.reason).not.toMatch(/delete/i)
    expect(m.table.listSessions().find((x) => x.id === s.id)).toBeDefined()
  })

  it('gives a locked signal along with the failure when another side holds the conversation', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await m.processes.sleepSession(s.id)

    a.failCreate = Object.assign(new Error('This conversation is already open elsewhere'), {
      code: 'conversation_locked',
    })
    const r = await m.processes.resumeSession(s.id)

    expect(r.resumed).toBe(false)
    expect(r.lockedElsewhere).toBe(true)
  })

  it('refuses it right after a wake whose catch-up still listed it (#3321)', async () => {
    const { a, m, call } = setup()
    Object.assign(a, { readExternalHistory: async () => [] })
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    store.messages.appendMessages([{ sessionId: s.id, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 1 }])
    await m.processes.sleepSession(s.id)
    expect((await m.processes.resumeSession(s.id)).resumed).toBe(true)
    await m.processes.sleepSession(s.id)
    a.gone = true
    const r = await m.processes.resumeSession(s.id)
    expect(r.reason).toMatch(/has no record of this conversation any more\. The history kept here is still readable/)
    expect(r.lockedElsewhere).toBeUndefined()
  })

  describe('a conversation the tool says is gone, in a session the agent never wrote into', () => {
    class ForgetsUnanswered extends FakeAdapter {
      opened: (string | undefined)[] = []
      ids = ['ext-old', 'ext-new']
      refuse = false
      override async createSession(opts: CreateSessionOpts, emit: EventSink) {
        this.opened.push(opts.resumeExternalId)
        if (this.refuse && opts.resumeExternalId) throw Object.assign(new Error('Fake has no record of this conversation'), { code: 'conversation_gone' })
        const h = await super.createSession(opts, emit)
        if (!opts.resumeExternalId) this.last!.externalId = this.ids.shift() ?? null
        return h
      }
    }
    const open = async (imported?: string) => {
      const a = new ForgetsUnanswered()
      const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
      const m = testHost(store, adapters, (e) => events.push(e))
      const call = createRpcHandler(m, adapters)
      const p = (await trustedProject(call, tmpdir())) as { id: string }
      const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', ...(imported ? { resumeExternalId: imported, importHistory: true } : {}) })) as { id: string }
      a.opened = []
      a.refuse = true
      await m.processes.sleepSession(s.id)
      return { a, m, id: s.id }
    }

    it('starts a new conversation instead of failing, and keeps it for the next wake', async () => {
      const { a, m, id } = await open()
      store.messages.appendMessages([{ sessionId: id, seq: 1, role: 'user', kind: 'text', payload: { text: 'hello' }, ts: 1 }])
      const r = await m.processes.resumeSession(id)
      expect(r.resumed).toBe(true)
      expect(a.opened).toEqual(['ext-old', undefined])
      expect(m.table.listSessions().find((x) => x.id === id)?.externalId).toBe('ext-new')
      await m.processes.sleepSession(id)
      a.opened = []
      store.messages.appendMessages([{ sessionId: id, seq: 2, role: 'assistant', kind: 'text', payload: { text: 'hi' }, ts: 2 }])
      await m.processes.resumeSession(id)
      expect(a.opened).toEqual(['ext-new'])
    })

    it('counts a tool step the agent made as something it wrote: a turn that ran tools and no text keeps its conversation', async () => {
      const { a, m, id } = await open()
      store.messages.appendMessages([{ sessionId: id, seq: 1, role: 'system', kind: 'tool_call', payload: { name: 'shell' }, ts: 1 }])
      expect((await m.processes.resumeSession(id)).resumed).toBe(false)
      expect(a.opened).toEqual(['ext-old'])
    })

    it('still wakes when the host stopped before it stored where the new conversation begins', async () => {
      const { a, m, id } = await open()
      store.messages.appendMessages([{ sessionId: id, seq: 1, role: 'user', kind: 'text', payload: { text: 'hello' }, ts: 1 }])
      const set = store.settings.setAppSetting.bind(store.settings)
      const stopped = vi.spyOn(store.settings, 'setAppSetting').mockImplementation((key, value) => {
        if (key.startsWith('fresh_start:')) throw new Error('the host stopped')
        set(key, value)
      })
      await expect(m.processes.resumeSession(id)).rejects.toThrow('the host stopped')
      stopped.mockRestore()
      const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', a]]), () => {})
      expect(await next.processes.resumeSession(id)).toMatchObject({ resumed: true, session: { externalId: 'ext-new' } })
    })

    it('asks only for what the agent wrote since the present conversation began: what another tool wrote before a switch does not count (#3367)', async () => {
      const { a, m, id } = await open()
      store.messages.appendMessages([{ sessionId: id, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 1 }])
      m.starts.forgetConversation(m.table.sessionOf(id))
      await m.processes.resumeSession(id)
      await m.processes.sleepSession(id)
      a.opened = []
      expect((await m.processes.resumeSession(id)).resumed).toBe(true)
      expect(a.opened).toEqual(['ext-new', undefined])
    })

    it('starts over once: a new conversation the tool also refuses does not start another', async () => {
      const { a, m, id } = await open()
      a.failCreate = Object.assign(new Error('Fake has no record of this conversation'), { code: 'conversation_gone' })
      const r = await m.processes.resumeSession(id)
      expect(r.resumed).toBe(false)
      expect(a.opened).toEqual(['ext-old', undefined])
    })

    it('fails as before once the agent has written anything into the session, or when it was imported from the tool', async () => {
      const wrote = await open()
      store.messages.appendMessages([{ sessionId: wrote.id, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 1 }])
      const r = await wrote.m.processes.resumeSession(wrote.id)
      expect(r.resumed).toBe(false)
      expect(r.reason).toMatch(/has no record of this conversation/)
      expect(wrote.a.opened).toEqual(['ext-old'])
      expect(wrote.m.table.listSessions().find((x) => x.id === wrote.id)?.externalId).toBe('ext-old')

      const imported = await open('ext-origin')
      const again = await imported.m.processes.resumeSession(imported.id)
      expect(again.resumed).toBe(false)
      expect(imported.a.opened).toEqual(['ext-origin'])
    })
  })

  it("answers an older window's agents.forkConversation as an unknown method, and the session stays as it was", async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    const before = m.table.listSessions().find((x) => x.id === s.id)!.externalId
    await expect(call('agents.forkConversation', { sessionId: s.id })).rejects.toThrow(
      'Unknown method: agents.forkConversation. This Centralu host does not have it; the window may be from another build.',
    )
    expect(m.table.listSessions().find((x) => x.id === s.id)!.externalId).toBe(before)
  })

  it("reads no tool's list of past conversations in a project no longer trusted (#2643)", async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    await m.projects.registry.setProjectTrusted(p.id, false)
    expect(await call('agents.listExternalSessions', { projectId: p.id, tool: 'claude' })).toMatchObject({ supported: false })
  })

  it('switches no tool in a project no longer trusted: the session keeps its tool and conversation (#2643)', async () => {
    const other = new GoneAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new GoneAdapter()], ['codex', other]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    const before = m.table.listSessions().find((x) => x.id === s.id)!
    await m.projects.registry.setProjectTrusted(p.id, false)

    await expect(call('agents.switchTool', { sessionId: s.id, tool: 'codex' })).rejects.toThrow(/is not trusted/)
    expect(m.table.listSessions().find((x) => x.id === s.id)).toMatchObject({ tool: 'claude', externalId: before.externalId })
    await m.tenure.disposeAll()
  })

  it('wakes when the list to catch up from cannot be fetched (the tool may just be briefly unavailable)', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await m.processes.sleepSession(s.id)

    Object.assign(a, { listExternalSessions: async () => { throw new Error('could not fetch the list') }, readExternalHistory: async () => [] })
    const r = await m.processes.resumeSession(s.id)

    expect(r.resumed).toBe(true)
  })
})

describe('the same conversation is not opened by two at once', () => {
  class ResumeAdapter extends FakeAdapter {
    async listExternalSessions() {
      return [{ externalId: 'ext-1', title: 'Work from yesterday', updatedAt: 1 }]
    }
    async readExternalHistory() {
      return [{ role: 'user' as const, text: 'Work from yesterday' }]
    }
  }
  const setup = () => {
    const a = new ResumeAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { a, m, call: createRpcHandler(m, adapters) }
  }

  it('says who is holding an already-open conversation when it is loaded again', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })

    await expect(
      call('agents.createSession', {
        projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
      }),
    ).rejects.toThrow(/already open in the ".*" session/)
    expect(m.table.listSessions()).toHaveLength(1)
  })

  it('says so too while the session holding it sleeps (#3332)', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }

    await m.processes.sleepSession(s.id)

    await expect(
      call('agents.createSession', {
        projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
      }),
    ).rejects.toThrow(/already open in the ".*" session/)
    expect(m.table.listSessions()).toHaveLength(1)
  })
})

describe('catching up on a conversation continued outside', () => {
  class SyncAdapter extends FakeAdapter {
    toolHistory: HistoryMessage[] = []
    async listExternalSessions() {
      return [{ externalId: 'ext-1', title: 'Conversation', updatedAt: 1 }]
    }
    async readExternalHistory() {
      return this.toolHistory
    }
  }
  const setup = () => {
    const a = new SyncAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { a, m, call: createRpcHandler(m, adapters) }
  }
  const texts = async (call: ReturnType<typeof createRpcHandler>, id: string) =>
    ((await call('messages.load', { sessionId: id, limit: 200 })) as { payload: { text?: string } }[])
      .map((r) => r.payload.text)
      .filter(Boolean)

  it('appends only the part that grew outside, without duplicating', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'First answer' },
    ]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    expect(await texts(call, s.id)).toEqual(['First question', 'First answer'])

    await m.processes.sleepSession(s.id)

    a.toolHistory.push({ role: 'user', text: 'something said in the terminal' }, { role: 'assistant', text: 'a terminal answer' })

    await m.processes.resumeSession(s.id)

    expect(await texts(call, s.id)).toEqual(['First question', 'First answer', 'something said in the terminal', 'a terminal answer'])
    expect(events.some((e) => e.type === 'history_synced')).toBe(true)
    const rows = (await call('messages.load', { sessionId: s.id, limit: 200 })) as { role: string; payload: { text?: string; transcript?: boolean } }[]
    expect(rows.find((r) => r.payload.text === 'something said in the terminal')?.payload.transcript).toBe(true)
  })

  it('appends nothing when nothing happened outside', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'First question' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }

    await m.processes.sleepSession(s.id)
    await m.processes.resumeSession(s.id)

    expect(await texts(call, s.id)).toEqual(['First question'])
  })

  const rows = async (call: ReturnType<typeof createRpcHandler>, id: string) =>
    ((await call('messages.load', { sessionId: id, limit: 200 })) as { kind: string; payload: { text?: string; type?: string } }[])
      .map((r) => (r.kind === 'marker' ? `[${r.payload.type}]` : r.payload.text))
  const compacted = (id?: string) => ({ role: 'system', event: { type: 'compaction', sessionId: '', ...(id ? { id } : {}), failed: false } }) as const
  const compaction = compacted('c1')

  it('stores a compaction in the tool\'s record as the marker a live compaction leaves (import)', async () => {
    const { a, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'First question' }, { role: 'assistant', text: 'First answer' }, compaction, { role: 'user', text: 'after' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    expect(await rows(call, s.id)).toEqual(['First question', 'First answer', '[compaction]', 'after'])
    const stored = ((await call('messages.load', { sessionId: s.id, limit: 200 })) as StoredMessage[]).find((r) => r.kind === 'marker')!
    expect(stored).toMatchObject({ role: 'system', payload: { type: 'compaction', sessionId: s.id, failed: false } })
  })

  it('a compaction seen live is not stored again when catching up, and one that ran outside is', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'First question' }, { role: 'assistant', text: 'First answer' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    a.last!.emitEvent({ ...compaction.event, sessionId: s.id })
    await m.processes.sleepSession(s.id)
    a.toolHistory.push(compaction, { role: 'user', text: 'said in the terminal' }, compacted('c2'), { role: 'assistant', text: 'a terminal answer' })
    await m.processes.resumeSession(s.id)
    expect(await rows(call, s.id)).toEqual([
      'First question', 'First answer', '[compaction]', 'said in the terminal', '[compaction]', 'a terminal answer',
    ])
  })

  const toolCall = (callId: string, command: string): HistoryEvent => ({ type: 'tool_call', sessionId: '', callId, summary: { tool: 'Bash', title: command, paths: [] }, input: { command } })
  const toolResult = (callId: string, output: string): HistoryEvent => ({ type: 'tool_result', sessionId: '', callId, ok: true, summary: output, output })
  const recorded = (e: HistoryEvent) => ({ role: 'system', event: e }) as const
  const shapes = (rows: StoredMessage[]) =>
    rows.map((r) => (r.kind === 'text' ? r.payload : { kind: r.kind, payload: { ...(r.payload as object), sessionId: undefined } }))

  it("stores the tool calls in the tool's record as the rows live ones leave (import)", async () => {
    const { a, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [
      { role: 'user', text: 'List the files' },
      recorded(toolCall('tu1', 'ls')),
      recorded(toolResult('tu1', 'a.txt')),
      { role: 'assistant', text: 'One file' },
    ]
    const imported = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    const stored = (await call('messages.load', { sessionId: imported.id, limit: 200 })) as StoredMessage[]
    expect(stored.filter((r) => r.kind !== 'text').map((r) => r.payload)).toEqual([
      expect.objectContaining({ type: 'tool_call', sessionId: imported.id, callId: 'tu1' }),
      expect.objectContaining({ type: 'tool_result', sessionId: imported.id, callId: 'tu1' }),
    ])
    const watched = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    for (const e of [toolCall('tu1', 'ls'), toolResult('tu1', 'a.txt')]) a.last!.emitEvent({ ...e, sessionId: watched.id })
    const live = (await call('messages.load', { sessionId: watched.id, limit: 200 })) as StoredMessage[]
    expect(shapes(stored.filter((r) => r.kind !== 'text'))).toEqual(shapes(live.filter((r) => r.kind !== 'text')))
  })

  it('a tool call seen live is not stored again when catching up, and one made outside is', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'List the files' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    a.last!.emitEvent({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'Let me look' })
    a.last!.emitEvent({ ...toolCall('tu1', 'ls'), sessionId: s.id })
    a.last!.emitEvent({ ...toolResult('tu1', 'a.txt'), sessionId: s.id })
    await m.processes.sleepSession(s.id)
    a.toolHistory.push(
      { role: 'assistant', text: 'Let me look' },
      recorded(toolCall('tu1', 'ls')),
      recorded(toolResult('tu1', 'a.txt')),
      { role: 'user', text: 'said in the terminal' },
      recorded(toolCall('tu2', 'pwd')),
      recorded(toolResult('tu2', '/work')),
      { role: 'assistant', text: 'a terminal answer' },
    )
    await m.processes.resumeSession(s.id)
    const stored = (await call('messages.load', { sessionId: s.id, limit: 200 })) as StoredMessage[]
    expect(stored.map((r) => (r.kind === 'text' ? (r.payload as { text: string }).text : `${r.kind}:${(r.payload as { callId: string }).callId}`))).toEqual([
      'List the files', 'Let me look', 'tool_call:tu1', 'tool_result:tu1',
      'said in the terminal', 'tool_call:tu2', 'tool_result:tu2', 'a terminal answer',
    ])
  })

  const label = (r: StoredMessage) =>
    r.kind === 'text' ? (r.payload as { text: string }).text : r.kind === 'marker' ? `[${(r.payload as { type: string }).type}]` : `${(r.payload as { cut?: true }).cut ? 'cut' : r.kind}:${(r.payload as { callId: string }).callId}`
  const catchUp = async (live: NormalizedEvent[], outside: HistoryMessage[]) => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'List the files' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    a.last!.emitEvent({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'Let me look' })
    for (const e of live) a.last!.emitEvent({ ...e, sessionId: s.id } as NormalizedEvent)
    await m.processes.sleepSession(s.id)
    a.toolHistory.push({ role: 'assistant', text: 'Let me look' }, ...outside)
    await m.processes.resumeSession(s.id)
    return ((await call('messages.load', { sessionId: s.id, limit: 200 })) as StoredMessage[]).map(label)
  }

  it('parallel calls the host saw start, listed by the record each with its result, are stored once', async () => {
    const rows = await catchUp(
      [toolCall('tc1', 'a'), toolCall('tc2', 'b')],
      [recorded(toolCall('tc1', 'a')), recorded(toolResult('tc1', 'A')), recorded(toolCall('tc2', 'b')), recorded(toolResult('tc2', 'B')), { role: 'assistant', text: 'done' }],
    )
    expect(rows).toEqual(['List the files', 'Let me look', 'tool_call:tc1', 'tool_call:tc2', 'cut:tc1', 'cut:tc2', 'tool_result:tc1', 'tool_result:tc2', 'done'])
  })

  it('parallel calls that finished in another order live than the record lists them are stored once', async () => {
    const rows = await catchUp(
      [toolCall('tc1', 'a'), toolCall('tc2', 'b'), toolResult('tc2', 'B'), toolResult('tc1', 'A')],
      [recorded(toolCall('tc1', 'a')), recorded(toolResult('tc1', 'A')), recorded(toolCall('tc2', 'b')), recorded(toolResult('tc2', 'B')), { role: 'assistant', text: 'done' }],
    )
    expect(rows).toEqual(['List the files', 'Let me look', 'tool_call:tc1', 'tool_call:tc2', 'tool_result:tc2', 'tool_result:tc1', 'done'])
  })

  it('an event our record lacks, first in the stretch, is stored, and the ones after it we hold are not', async () => {
    const rows = await catchUp(
      [toolCall('tc2', 'b'), toolResult('tc2', 'B')],
      [recorded(toolCall('tc0', 'z')), recorded(toolResult('tc0', 'Z')), recorded(toolCall('tc2', 'b')), recorded(toolResult('tc2', 'B'))],
    )
    expect(rows).toEqual(['List the files', 'Let me look', 'tool_call:tc2', 'tool_result:tc2', 'tool_call:tc0', 'tool_result:tc0'])
  })

  it("a background agent's launch, whose result the record has right after it and live never sent, is not stored twice", async () => {
    const agent: HistoryEvent = { type: 'tool_call', sessionId: '', callId: 'tu9', summary: { tool: 'Agent', title: 'Review', paths: [] } }
    const rows = await catchUp(
      [agent, toolCall('tu10', 'ls'), toolResult('tu10', 'a.txt')],
      [recorded(agent), { ...recorded(toolResult('tu9', 'launched')), standIn: true }, recorded(toolCall('tu10', 'ls')), recorded(toolResult('tu10', 'a.txt'))],
    )
    expect(rows).toEqual(['List the files', 'Let me look', 'tool_call:tu9', 'tool_call:tu10', 'tool_result:tu10', 'cut:tu9'])
  })

  it.each([
    ['this host stored gets no second marker', compaction, ['tool_call:tc1', 'after', 'cut:tc1']],
    ['an older host stored without its id gets a second marker', compacted(), ['tool_call:tc1', '[compaction]', 'after', 'cut:tc1']],
  ])('a compaction %s, and the interrupted command it did not keep is added', async (_, live, added) => {
    const rows = await catchUp([live.event], [recorded(toolCall('tc1', 'sleep 100')), compaction, { role: 'assistant', text: 'after' }])
    expect(rows).toEqual(['List the files', 'Let me look', '[compaction]', ...added])
  })

  const continuedTurn = async (note: HistoryMessage) => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'Make ten Bash calls', id: '99999999-0000-4000-8000-ce47a1ce47a1' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }
    const live: NormalizedEvent[] = [
      toolCall('tc1', 'sleep 6'), toolResult('tc1', ''),
      { type: 'notice', sessionId: '', level: 'info', from: 'Centralu', label: 'update', text: 'Centralu was updated during this turn' },
      toolCall('tc2', 'sleep 6'), toolResult('tc2', ''), toolCall('tc3', 'sleep 6'),
    ]
    for (const e of live) a.last!.emitEvent({ ...e, sessionId: s.id })
    await m.processes.sleepSession(s.id)
    a.toolHistory.push(
      recorded(toolCall('tc1', 'sleep 6')), recorded(toolResult('tc1', '')),
      note,
      recorded(toolCall('tc2', 'sleep 6')), recorded(toolResult('tc2', '')), recorded(toolCall('tc3', 'sleep 6')),
    )
    await m.processes.resumeSession(s.id)
    return ((await call('messages.load', { sessionId: s.id, limit: 200 })) as StoredMessage[]).map(label)
  }
  const note = '[Centralu] Centralu on this machine was updated while your turn was running. Continue where you stopped.'
  const held = ['Make ten Bash calls', 'tool_call:tc1', 'tool_result:tc1', '[notice]', 'tool_call:tc2', 'tool_result:tc2', 'tool_call:tc3', 'cut:tc3']

  it("does not store Centralu's own note, known by the id it wrote it under, as the person's message, nor what followed it twice", async () => {
    expect(await continuedTurn({ role: 'user', text: note, id: '88888888-0000-4000-8000-ce47a1ce47a1' })).toEqual(held)
  })

  it("never stores Centralu's own Continue note as the person's message, also where the tool keeps no id of Centralu's, and no call twice (#1626 review)", async () => {
    expect(await continuedTurn({ role: 'user', text: UPDATE_CONTINUE_TEXT })).toEqual(held)
  })

  it("never stores the retry note of a turn the provider ended for capacity as the person's message, nor what followed it twice (#1693)", async () => {
    expect(await continuedTurn({ role: 'user', text: RETRY_NOTE })).toEqual(held)
  })

  it('anchors on the last input Centralu wrote when its record holds no words at all (only mail went in)', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1' })) as { id: string }
    a.last!.emitEvent({ type: 'notice', sessionId: s.id, level: 'info', from: 'Centralu', label: 'mail', text: 'Mail went in' })
    a.last!.emitEvent({ ...toolCall('tc1', 'ls'), sessionId: s.id })
    await m.processes.sleepSession(s.id)
    a.toolHistory = [{ role: 'user', text: '[Centralu] mail', id: '99999999-0000-4000-8000-ce47a1ce47a1' }, recorded(toolCall('tc1', 'ls')), { role: 'user', text: 'typed in a terminal' }]
    await m.processes.resumeSession(s.id)
    const stored = ((await call('messages.load', { sessionId: s.id, limit: 200 })) as StoredMessage[]).map(label)
    expect(stored).toEqual(['[notice]', 'tool_call:tc1', 'cut:tc1', 'typed in a terminal'])
  })

  it('does not append when the last message we know cannot be found (better than piling up a duplicate)', async () => {
    const { a, m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'First question' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }

    await m.processes.sleepSession(s.id)
    a.toolHistory = [{ role: 'user', text: 'a completely different conversation' }]
    await m.processes.resumeSession(s.id)

    expect(await texts(call, s.id)).toEqual(['First question'])
  })
})

describe('catches up a session even when its cwd differs from the project path', () => {
  it("a session born in a folder outside the project catches up from that folder's history", async () => {
    const a = new CwdFiledAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const projectDir = mkdtempSync(join(tmpdir(), 'cc-p6-project-'))
    const appDir = mkdtempSync(join(tmpdir(), 'cc-p6-app-'))
    try {
      const p = (await trustedProject(call, projectDir)) as { id: string }
      const s = await m.starts.createSession({ projectId: p.id, cwd: appDir, tool: 'claude' })
      await m.processes.sleepSession(s.id)

      a.toolHistory = [
        { role: 'user', text: 'something said in the terminal' },
        { role: 'assistant', text: 'a terminal answer' },
      ]
      await m.processes.resumeSession(s.id)

      const texts = ((await call('messages.load', { sessionId: s.id, limit: 200 })) as { payload: { text?: string } }[])
        .map((r) => r.payload.text)
        .filter(Boolean)
      expect(texts).toEqual(['something said in the terminal', 'a terminal answer'])
      expect(events.some((e) => e.type === 'history_synced' && e.sessionId === s.id)).toBe(true)
      expect(a.readFrom).toEqual([appDir])
    } finally {
      rmSync(projectDir, { recursive: true, force: true })
      rmSync(appDir, { recursive: true, force: true })
    }
  })
})

describe('when resuming hangs', () => {
  it('a hung spawn fails with a named stage, and Retry starts fresh', async () => {
    const s = await rpc('agents.createSession', { projectId: (await addProject()).id, cwd: tmpdir(), tool: 'claude' }) as { id: string }
    await mgr.processes.sleepSession(s.id)

    vi.useFakeTimers()
    try {
      adapter.hangCreate = true
      const attempt = mgr.processes.resumeSession(s.id)
      await vi.waitFor(() => expect(adapter.resolveLate).not.toBeNull())
      await vi.advanceTimersByTimeAsync(150_100)
      const r = await attempt
      expect(r.resumed).toBe(false)
      expect(r.reason).toMatch(/Starting claude did not finish within 150 seconds/)

      adapter.hangCreate = false
      const retry = mgr.processes.resumeSession(s.id)
      await vi.advanceTimersByTimeAsync(1)
      expect((await retry).resumed).toBe(true)

      adapter.resolveLate!()
      await vi.advanceTimersByTimeAsync(1)
      await Promise.resolve()
      expect(adapter.lateHandle!.disposed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('when the resume identifier does not exist yet', () => {
  class LateIdAdapter extends FakeAdapter {
    override async createSession(opts: CreateSessionOpts, emit: EventSink) {
      const h = await super.createSession(opts, emit)
      h.externalId = null
      return h
    }
  }
  const setup = () => {
    const a = new LateIdAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    return { a, m, call: createRpcHandler(m, adapters) }
  }

  it('just starts fresh when nothing has been said yet (there is nothing to lose)', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }

    const r = (await call('agents.restartSession', { sessionId: s.id })) as { resumed: boolean }
    expect(r.resumed).toBe(true)
    expect(m.table.isLive(s.id)).toBe(true)
  })

  it('states the reason when there is a record but no identifier', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as {
      id: string
    }
    await call('agents.send', { sessionId: s.id, text: 'leftover words' })

    const r = (await m.processes.restartSession(s.id)) as { resumed: boolean; reason?: string }
    expect(r.resumed).toBe(false)
    expect(r.reason).toMatch(/Lost this session's resume id/)
  })

  const mail = [{ messageId: 'm_1', title: 'Hello', sender: { kind: 'person' }, kind: 'note' }]
  it.each<[string, Pick<StoredMessage, 'role' | 'kind'>, Record<string, unknown>, boolean]>([
    ['a notice', { role: 'system', kind: 'marker' }, { type: 'notice', level: 'warning', from: 'Centralu', text: 'Setup failed' }, true],
    ['an error', { role: 'system', kind: 'marker' }, { type: 'error', error: { message: 'exited' } }, true],
    ['mail the agent got', { role: 'system', kind: 'marker' }, { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: 'Mail', mail }, true],
    ['mail an older build delivered', { role: 'system', kind: 'marker' }, { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from Lead' }, true],
    ['mail the agent sent', { role: 'system', kind: 'marker' }, { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: 'Sent a mail', sent: true, mail }, true],
    ['a handoff', { role: 'system', kind: 'marker' }, { type: 'handoff', from: 'Before', note: 'Go on' }, true],
    ['a compaction', { role: 'system', kind: 'marker' }, { type: 'compaction' }, true],
    ['a message the agent never answered', { role: 'user', kind: 'text' }, { text: 'hello' }, true],
    ['a reply', { role: 'assistant', kind: 'text' }, { text: 'hi' }, false],
    ['a tool step', { role: 'system', kind: 'tool_call' }, { type: 'tool_call' }, false],
  ])('with no identifier and only %s in the record, starts fresh or states the loss', async (_what, row, payload, fresh) => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    store.messages.appendMessages([{ sessionId: s.id, seq: 1, ...row, payload: { ...payload, sessionId: s.id }, ts: 1 }])

    expect((await m.processes.restartSession(s.id)).resumed).toBe(fresh)
  })

  it('calls it a conversation from the first thing the agent did, whatever that was, and not for what the person wrote (#3361)', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const wakesWith = async (row: Pick<StoredMessage, 'role' | 'kind'>) => {
      const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
      const said = { sessionId: s.id, seq: 1, role: 'user' as const, kind: 'text' as const, payload: { text: 'hello' }, ts: 1 }
      store.messages.appendMessages([said, { ...said, seq: 2, ...row, payload: {} }])
      return (await m.processes.restartSession(s.id)).resumed
    }
    for (const kind of ['tool_call', 'tool_result', 'approval', 'image', 'app_view'] as const) expect(await wakesWith({ role: 'system', kind }), kind).toBe(false)
    for (const kind of ['text', 'reasoning'] as const) expect(await wakesWith({ role: 'assistant', kind }), kind).toBe(false)
    expect(await wakesWith({ role: 'user', kind: 'text' })).toBe(true)
  })

  it('a fresh-start boundary that is not a number excuses no history since', async () => {
    const { m, call } = setup()
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await call('agents.send', { sessionId: s.id, text: 'leftover words' })
    store.settings.setAppSetting(freshStartKey(s.id), 'not a seq')

    const r = (await m.processes.restartSession(s.id)) as { resumed: boolean; reason?: string }
    expect(r.resumed).toBe(false)
    expect(r.reason).toMatch(/Lost this session's resume id/)
  })
})

describe('resumes the conversation it was pulled back from before the tool has named one', () => {
  class NoIdAdapter extends FakeAdapter {
    resumedWith: string | undefined
    override async createSession(opts: CreateSessionOpts, emit: EventSink) {
      this.resumedWith = opts.resumeExternalId
      const h = await super.createSession(opts, emit)
      h.externalId = null
      return h
    }
    async listExternalSessions() {
      return [{ externalId: 'ext-origin', title: 'Original', updatedAt: 1 }]
    }
    async readExternalHistory() {
      return [{ role: 'user' as const, text: 'loaded conversation' }]
    }
  }

  it('holds it from the start, and a wake goes on with it', async () => {
    const a = new NoIdAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const p = (await trustedProject(call, tmpdir())) as { id: string }

    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude',
      resumeExternalId: 'ext-origin', importHistory: true,
    })) as { id: string }

    expect(m.table.listSessions().find((x) => x.id === s.id)!.externalId).toBe('ext-origin')
    expect((await call('messages.load', { sessionId: s.id, limit: 10 })) as unknown[]).not.toHaveLength(0)

    await m.processes.sleepSession(s.id)
    a.resumedWith = undefined

    const r = await m.processes.resumeSession(s.id)

    expect(r.resumed).toBe(true)
    expect(a.resumedWith).toBe('ext-origin')
  })
})

describe('resuming happens once even with simultaneous messages', () => {
  class SlowAdapter extends FakeAdapter {
    creations = 0
    override async createSession(opts: CreateSessionOpts, emit: EventSink) {
      this.creations++
      await new Promise((r) => setTimeout(r, 20))
      return super.createSession(opts, emit)
    }
  }

  it('two sends wait on the same resume — only one process starts', async () => {
    const a = new SlowAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    const s = (await call('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await m.processes.sleepSession(s.id)
    a.creations = 0

    await Promise.all([
      call('agents.send', { sessionId: s.id, text: 'words from the person' }),
      call('agents.send', { sessionId: s.id, text: 'words from the Assistant' }),
    ])

    expect(a.creations).toBe(1)
    expect(a.handleOf(s.id)!.sent).toEqual(expect.arrayContaining(['words from the person', 'words from the Assistant']))
  })
})

describe('catches up even from history accumulated as deltas', () => {
  class SyncAdapter2 extends FakeAdapter {
    toolHistory: { role: 'user' | 'assistant'; text: string }[] = []
    async listExternalSessions() {
      return [{ externalId: 'ext-1', title: 'Conversation', updatedAt: 1 }]
    }
    async readExternalHistory() {
      return this.toolHistory
    }
  }

  it('reassembles the last response from its chunks to match, and appends only what follows', async () => {
    const a = new SyncAdapter2()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const call = createRpcHandler(m, adapters)
    const p = (await trustedProject(call, tmpdir())) as { id: string }
    a.toolHistory = [{ role: 'user', text: 'Question' }]
    const s = (await call('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string }

    const h = a.handleOf(s.id)!
    h.emitDelta('the first half ')
    h.emitDelta('and second half of the answer')
    a.toolHistory.push({ role: 'assistant', text: 'the first half and second half of the answer' })

    await m.processes.sleepSession(s.id)
    a.toolHistory.push({ role: 'user', text: 'something said in the terminal' }, { role: 'assistant', text: 'a terminal answer' })

    await m.processes.resumeSession(s.id)

    const texts = ((await call('messages.load', { sessionId: s.id, limit: 200 })) as { payload: { text?: string } }[])
      .map((r) => r.payload.text)
      .filter(Boolean)
    expect(texts).toEqual(['Question', 'the first half and second half of the answer', 'something said in the terminal', 'a terminal answer'])
    expect(events.some((e) => e.type === 'history_synced' && e.added === 2)).toBe(true)
  })
})

describe('resuming returns to where it was created', () => {
  it("starts a new session in its project's folder", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'cc-cwd-'))
    const p = (await trustedProject(rpc, tmpdir())) as { id: string; path: string }
    await rpc('agents.createSession', { projectId: p.id, cwd: elsewhere, tool: 'claude' })
    expect(adapter.lastCwd).toBe(p.path)
    rmSync(elsewhere, { recursive: true, force: true })
  })

  it('launches in the directory the session started in, even if the project path changed', async () => {
    const startedIn = mkdtempSync(join(tmpdir(), 'cc-cwd-'))
    const p = (await trustedProject(rpc, tmpdir())) as { id: string; path: string }
    const s = await mgr.starts.createSession({ projectId: p.id, cwd: startedIn, tool: 'claude' })

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const restarted = testHost(store, adapters, () => {})
    adapter.lastCwd = null

    await createRpcHandler(restarted, adapters)('agents.resumeSession', { sessionId: s.id })

    expect(adapter.lastCwd).toBe(startedIn)
    expect(adapter.lastCwd).not.toBe(p.path)
    rmSync(startedIn, { recursive: true, force: true })
  })

  it('launches an old session that has no folder of its own in the store in its project', async () => {
    const p = (await trustedProject(rpc, tmpdir())) as { id: string; path: string }
    store.sessions.upsertSession({
      id: 'old', projectId: p.id, kind: 'worker', tool: 'claude', externalId: 'ext-1', name: 'Old session',
      autoNamed: false, state: 'idle', lastSeq: 0,
      createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null, serviceTier: null,
      importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    })
    expect(store.sessions.folders().find((f) => f.id === 'old')?.cwd).toBeNull()

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const restarted = testHost(store, adapters, () => {})
    expect(restarted.table.sessionOf('old').folder).toBe(p.path)
    await restarted.processes.resumeSession('old')

    expect(adapter.lastCwd).toBe(p.path)
  })
})
