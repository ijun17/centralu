import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { normalizeNotification } from '../adapters/codex/normalize.js'
import { recordedNotifications } from '../adapters/codex/recorded.test-helpers.js'
import { SessionRecord, STREAM_FLUSH_CHARS, STREAM_FLUSH_MS, type SessionRecordHost } from './session-record.js'
import { SessionTable } from './session-core.js'
import { noModules } from './other-modules.test-helpers.js'

/*
 * What a session's events leave in the store, on its own (#428): one row per streamed message, closed at a boundary
 * and only then searchable (#66), a new row when the message changes (#212), and the events that are their own rows.
 * The sessions module's tests (messages, search, transcripts) run the same rules through real turns.
 */

let store: Store
let rec: SessionRecord
const m = { id: 's', lastSeq: 0 } as SessionInfo

function open(file?: string) {
  store = new Store(file)
  store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  store.sessions.upsertSession({
    id: 's', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 's', autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
  m.lastSeq = 0
  const meta = new Map([['s', m]])
  rec = new SessionRecord({ store, meta, writeSession: new SessionTable().writeSession } as unknown as SessionRecordHost, noModules)
}
beforeEach(() => open())
afterEach(() => store.close())

const delta = (text: string, messageId?: string): NormalizedEvent =>
  ({ type: 'message_delta', sessionId: 's', role: 'assistant', text, ...(messageId ? { messageId } : {}) }) as NormalizedEvent
const texts = () => store.messages.loadMessages('s', 50).filter((r) => r.kind === 'text').map((r) => (r.payload as { text: string }).text)

describe('a streamed message', () => {
  it('grows in one row, and is written out and indexed when a boundary closes it', () => {
    const first = rec.persistMessage(delta('Hel'), m)
    expect(rec.persistMessage(delta('lo'), m)).toBe(first)
    expect(store.messages.searchMessages('Hello', 5)).toEqual([])
    rec.persistMessage({ type: 'turn_complete', sessionId: 's' } as NormalizedEvent, m)
    expect(rec.streams.has('s')).toBe(false)
    expect(texts()).toEqual(['Hello'])
    expect(store.messages.searchMessages('Hello', 5).map((h) => h.seq)).toEqual([first])
    expect(m.lastSeq).toBe(first)
  })

  it('a chunk naming another message starts a new row (#212); an empty one starts none', () => {
    rec.persistMessage(delta('polling it now.', 'm1'), m)
    rec.persistMessage(delta('It is still running', 'm2'), m)
    expect(rec.persistMessage(delta(''), m)).toBe(rec.streams.get('s')!.seq)
    rec.closeStream('s')
    expect(texts()).toEqual(['polling it now.', 'It is still running'])
    rec.closeStream('s')
    expect(rec.persistMessage(delta(''), m)).toBeNull()
  })

  it("a notice an adapter sends mid-reply is a row of its own, and the reply goes on in a row after it", () => {
    // The chunks Codex's adapter sends for /goal while the model writes (adapters/codex/compact.test.ts)
    rec.persistMessage(delta('Looking at the tests.', 'msg-1'), m)
    rec.persistMessage(delta('Goal set: all tests green', 'centralu-notice-1'), m)
    rec.persistMessage(delta(' Still looking.', 'msg-1'), m)
    rec.persistMessage(delta('No goal set.', 'centralu-notice-2'), m)
    rec.closeStream('s')
    expect(texts()).toEqual(['Looking at the tests.', 'Goal set: all tests green', ' Still looking.', 'No goal set.'])
  })

  it('a tool call is its own row and closes the message before it', () => {
    rec.persistMessage(delta('Let me look.'), m)
    const call = rec.persistMessage({ type: 'tool_call', sessionId: 's', callId: 'c1', name: 'Read', input: {} } as unknown as NormalizedEvent, m)
    expect(texts()).toEqual(['Let me look.'])
    expect(store.messages.loadMessages('s', 50).map((r) => r.kind)).toEqual(['text', 'tool_call'])
    expect(m.lastSeq).toBe(call)
  })

  it('an event that is no row, and no boundary, leaves the open message alone', () => {
    rec.persistMessage(delta('half'), m)
    expect(rec.persistMessage({ type: 'state_change', sessionId: 's', state: 'working' } as NormalizedEvent, m)).toBeNull()
    expect(rec.streams.has('s')).toBe(true)
  })
})

/*
 * What a host that dies mid-answer leaves on disk (#66, #845). An open message is written when it starts and then only
 * every STREAM_FLUSH_CHARS characters or STREAM_FLUSH_MS, so that much is the most a crash may lose. A regression
 * there (a flush that never comes, or one that writes a stale body) loses a streaming reply on a crash and passes
 * every test that closes the stream first. Read here through a second connection on the file while the stream is
 * still open: what another process finds after this one is gone.
 */
describe('a message still streaming when the host dies', () => {
  let dir = ''
  let disk: Database.Database
  beforeEach(() => {
    store.close()
    dir = mkdtempSync(join(tmpdir(), 'cc-stream-flush-'))
    open(join(dir, 'store.db'))
    disk = new Database(join(dir, 'store.db'), { readonly: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
    disk.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const onDisk = (seq: number) => {
    const row = disk.prepare(`SELECT payload FROM messages WHERE session_id = 's' AND seq = ?`).get(seq) as { payload: string } | undefined
    return row ? (JSON.parse(row.payload) as { text: string }).text : null
  }

  it('the first chunk is on disk at once, and after that never more than STREAM_FLUSH_CHARS goes unwritten', () => {
    const seq = rec.persistMessage(delta('A'), m)!
    expect(onDisk(seq)).toBe('A')
    let said = 'A'
    let flushes = 0
    // Every size from the first chunk to a few times the bound, one character at a time
    for (let i = 1; i <= 3 * STREAM_FLUSH_CHARS + 5; i++) {
      const before = onDisk(seq)!
      const chunk = String.fromCharCode(97 + (i % 26))
      rec.persistMessage(delta(chunk), m)
      said += chunk
      const now = onDisk(seq)!
      if (now !== before) flushes++
      expect(said.startsWith(now)).toBe(true)
      expect(said.length - now.length).toBeLessThan(STREAM_FLUSH_CHARS)
      // Written exactly when the unwritten part reaches the bound, and not before
      expect(now === said).toBe(i % STREAM_FLUSH_CHARS === 0)
    }
    expect(flushes).toBe(3)
    expect(rec.streams.has('s')).toBe(true)
  })

  it('a short chunk is written once STREAM_FLUSH_MS has passed since the last write', () => {
    const seq = rec.persistMessage(delta('slow '), m)!
    vi.setSystemTime(1_000_000 + STREAM_FLUSH_MS - 1)
    rec.persistMessage(delta('answer '), m)
    expect(onDisk(seq)).toBe('slow ')
    vi.setSystemTime(1_000_000 + STREAM_FLUSH_MS)
    rec.persistMessage(delta('arrives'), m)
    expect(onDisk(seq)).toBe('slow answer arrives')
    // The clock restarts at that write
    vi.setSystemTime(1_000_000 + 2 * STREAM_FLUSH_MS - 1)
    rec.persistMessage(delta('.'), m)
    expect(onDisk(seq)).toBe('slow answer arrives')
  })
})

/*
 * A message written while tools run (#2657): Codex sends the chunks of one agentMessage with tool calls starting and
 * ending between them. The order is the one #2657 read in a real session's stored rows; the notifications are the real
 * app-server's (long-command recording), only reordered to it.
 */
describe('a message that tools interrupt', () => {
  const call = { type: 'tool_call', sessionId: 's', callId: 'c1', summary: { tool: 'Read', title: 'Read' } } as NormalizedEvent
  const kinds = () => store.messages.loadMessages('s', 50).map((r) => r.kind)

  it('stays one row above the tool rows when Codex runs a command while writing it', () => {
    const notes = recordedNotifications('long-command')
    const chunks = notes.filter((x) => x.method === 'item/agentMessage/delta')
    const command = (method: string) =>
      notes.find((x) => x.method === method && (x.params as { item: { type: string } }).item.type === 'commandExecution')!
    const first = chunks.filter((x) => (x.params as { itemId: string }).itemId === 'msg_000001')
    const order = [
      ...first.slice(0, 4), command('item/started'), ...first.slice(4, 8), command('item/completed'), ...first.slice(8),
      ...chunks.filter((x) => (x.params as { itemId: string }).itemId === 'msg_000002'),
    ]
    const seqs = order.flatMap((x) => normalizeNotification('s', x)).map((e) => rec.persistMessage(e, m))
    rec.closeStream('s')
    expect(texts()).toEqual(['I’ll run the command and wait for it to complete.', 'done'])
    expect(kinds()).toEqual(['text', 'tool_call', 'tool_result', 'text'])
    // Every chunk of the first message carries its row's number, which the screen joins it by
    expect(new Set(seqs.filter((_, i) => order[i]!.method === 'item/agentMessage/delta').slice(0, first.length))).toEqual(new Set([1]))
    expect(m.lastSeq).toBe(4)
  })

  it('is taken back only by a chunk naming it, after a tool\'s row only', () => {
    rec.persistMessage(delta('a', 'm1'), m)
    rec.persistMessage(call, m)
    rec.persistMessage(delta('b', 'm1'), m)
    rec.persistMessage(call, m)
    // Unnamed: it could be the next message's
    rec.persistMessage(delta('c'), m)
    rec.persistMessage(call, m)
    rec.persistMessage(delta('d', 'm3'), m)
    rec.persistMessage(call, m)
    rec.persistMessage(delta('e', 'm2'), m)
    rec.persistMessage(delta('f', 'm3'), m)
    rec.persistMessage({ type: 'notice', sessionId: 's', level: 'info', text: 'n' }, m)
    rec.persistMessage(delta('g', 'm3'), m)
    rec.closeStream('s')
    expect(texts()).toEqual(['ab', 'c', 'd', 'e', 'f', 'g'])
  })

  it('is written out and searchable once the turn ends', () => {
    const seq = rec.persistMessage(delta('needle', 'm1'), m)
    rec.persistMessage(delta(' is', 'm1'), m)
    rec.persistMessage(call, m)
    // On disk and searchable as written so far while the tool runs (#2666), not only its first chunk
    expect(texts()).toEqual(['needle is'])
    expect(store.messages.searchMessages('needle is', 5).map((h) => h.seq)).toEqual([seq])
    // Another tool row with no new words between writes nothing again
    const writes = vi.spyOn(store.messages, 'appendMessages')
    rec.persistMessage(call, m)
    expect(writes.mock.calls.map(([rows]) => rows[0]!.kind)).toEqual(['tool_call'])
    writes.mockRestore()
    expect(rec.persistMessage(delta(' found', 'm1'), m)).toBe(seq)
    // The session's last row is still the tool's, below it
    expect(m.lastSeq).toBe(seq! + 2)
    rec.persistMessage({ type: 'turn_complete', sessionId: 's' }, m)
    expect(rec.streams.has('s')).toBe(false)
    expect(store.messages.searchMessages('needle is found', 5).map((h) => h.seq)).toEqual([seq])
    // The tool's row came while it was written, so the turn's answer reads past it
    expect(store.messages.loadMessages('s', 50)[0]!.payload).toMatchObject({ grewAfter: seq! + 2 })
  })
})
