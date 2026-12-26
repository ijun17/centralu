import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StoredMessage } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from './store.js'
import { storedRows } from './stored-rows.test-helpers.js'

const session = (s: Store, id: string) =>
  s.sessions.upsertSession({
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })

const seeded = (file = ':memory:') => {
  const s = new Store(file)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  session(s, 's1')
  return s
}

const KEEP_ALL = { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false }
const AGENT = 'toolu_agent'
const OUTPUT = `${'match\n'.repeat(100)}the conclusion is at the end`

const steps = (s: Store, sessionId = 's1', parent = AGENT) => [
  s.messages.appendSubagentMessage(sessionId, parent, { role: 'assistant', kind: 'reasoning', payload: { type: 'reasoning_delta', sessionId, text: 'look at the zebracorn tests' }, ts: 1 }),
  s.messages.appendSubagentMessage(sessionId, parent, {
    role: 'system', kind: 'tool_call',
    payload: { type: 'tool_call', sessionId, callId: 'sub1', summary: { tool: 'Grep', title: 'Grep: zebracorn', paths: [] }, input: { pattern: 'zebracorn' } },
    ts: 2,
  }),
  s.messages.appendSubagentMessage(sessionId, parent, {
    role: 'system', kind: 'tool_result',
    payload: { type: 'tool_result', sessionId, callId: 'sub1', ok: true, summary: OUTPUT.slice(0, 300), output: OUTPUT },
    ts: 3,
  }),
  s.messages.appendSubagentMessage(sessionId, parent, { role: 'assistant', kind: 'text', payload: { type: 'message_delta', sessionId, role: 'assistant', text: 'zebracorn is tested twice' }, ts: 4 }),
]

const conversation: StoredMessage[] = [
  { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: 'research the zebracorn tests' }, ts: 1 },
  {
    sessionId: 's1', seq: 2, role: 'system', kind: 'tool_call',
    payload: { type: 'tool_call', sessionId: 's1', callId: AGENT, summary: { tool: 'Agent', title: 'Research', paths: [] } },
    ts: 2,
  },
]

describe('a subagent\'s steps are kept under the call that launched it (#222)', () => {
  it('numbers the steps within each launch, and reads one launch\'s steps oldest first, paging forward', () => {
    const s = seeded()
    expect(steps(s)).toEqual([1, 2, 3, 4])
    expect(steps(s, 's1', 'toolu_other')).toEqual([1, 2, 3, 4])
    expect(s.messages.loadSubagentMessages('s1', AGENT).map((r) => [r.seq, r.kind])).toEqual([
      [1, 'reasoning'], [2, 'tool_call'], [3, 'tool_result'], [4, 'text'],
    ])
    expect(s.messages.loadSubagentMessages('s1', AGENT, { afterSeq: 1, limit: 2 }).map((r) => r.seq)).toEqual([2, 3])
    expect(s.messages.loadSubagentMessages('s1', 'toolu_unknown')).toEqual([])
    s.close()
  })

  it('a tool step reads as its card, its record kept on disk (#221)', () => {
    const s = seeded()
    steps(s)
    const tools = (rows: StoredMessage[]) => rows.filter((r) => r.kind === 'tool_call' || r.kind === 'tool_result').map((r) => r.payload)
    expect(tools(s.messages.loadSubagentMessages('s1', AGENT))).toEqual([
      { type: 'tool_call', sessionId: 's1', callId: 'sub1', summary: { tool: 'Grep', title: 'Grep: zebracorn', paths: [] } },
      { type: 'tool_result', sessionId: 's1', callId: 'sub1', ok: true, summary: OUTPUT.slice(0, 300) },
    ])
    expect(tools(storedRows(s, 's1', AGENT))).toMatchObject([{ input: { pattern: 'zebracorn' } }, { output: OUTPUT }])
    s.close()
  })

  it('the conversation does not hold them: its pages, its last seq and its search see none of it', async () => {
    const s = seeded()
    s.messages.appendMessages(conversation)
    steps(s)
    expect(s.messages.loadMessages('s1', 200)).toEqual(conversation)
    expect(s.messages.loadMessagesFrom('s1', 0, 200)).toEqual(conversation)
    expect(s.sessions.listSessions().find((x) => x.id === 's1')?.lastSeq).toBe(2)
    expect(s.messages.nextSeq('s1')).toBe(3)
    expect((await s.messages.searchMessages('zebracorn')).map((h) => h.seq)).toEqual([1])
    expect(await s.messages.searchMessages('tested twice')).toEqual([])
    s.close()
  })

  it('they stay with the session in the session archive and come back with it, and the purge takes them', async () => {
    const s = seeded()
    s.messages.appendMessages(conversation)
    steps(s)
    const before = await s.trash.listTrash()
    await s.trash.trashSession('s1', KEEP_ALL)
    expect(s.messages.loadSubagentMessages('s1', AGENT)).toHaveLength(4)
    const [row] = await s.trash.listTrash()
    expect(before).toEqual([])
    const ownBytes = conversation.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.payload)), 0)
    expect(row!.bytes).toBeGreaterThan(ownBytes + OUTPUT.length)
    expect(row!.messages).toBe(2)
    expect(await s.trash.purgeSession('s1', 3)).toBe(true)
    const db = (s as unknown as { db: Database.Database }).db
    expect((db.prepare(`SELECT COUNT(*) as n FROM subagent_messages`).get() as { n: number }).n).toBe(0)
    s.close()
  })

  it('a purge deletes them in chunks, letting the event loop run between, rather than in the session row\'s cascade', async () => {
    const s = seeded()
    s.messages.appendMessages(conversation)
    steps(s)
    await s.trash.trashSession('s1', KEEP_ALL)
    const yields = vi.spyOn(globalThis, 'setImmediate')
    await s.trash.purgeSession('s1', 3)
    expect(yields).toHaveBeenCalledTimes(1)
    yields.mockRestore()
    s.close()
  })
})

describe('v41 — the table for subagent steps (#222)', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('is added to a store written before it, which keeps its conversation as it was', () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-v41-'))
    const file = join(dir, 'store.db')
    const old = seeded(file)
    old.messages.appendMessages(conversation)
    old.close()
    const raw = new Database(file)
    raw.exec('DROP TABLE subagent_messages')
    raw.pragma('user_version = 40')
    raw.close()

    const s = new Store(file)
    expect(s.migrationsRun).toBe(49)
    expect(s.schemaVersion).toBe(s.latestKnownVersion)
    expect(s.messages.loadMessages('s1', 200)).toEqual(conversation)
    expect(steps(s)).toEqual([1, 2, 3, 4])
    s.close()
    const again = new Store(file)
    expect(again.migrationsRun).toBe(0)
    expect(again.messages.loadSubagentMessages('s1', AGENT)).toHaveLength(4)
    again.close()
  })
})
