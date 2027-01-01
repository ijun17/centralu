import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { linksReport, sessionLiveDefaults, writtenReports } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { normalizeNotification } from '../adapters/codex/normalize.js'
import { recordedNotifications } from '../adapters/codex/recorded.test-helpers.js'
import { __setSessionApiForTest, readClaudeHistory } from '../adapters/claude/history.js'
import { ClaudeStreamNormalizer } from '../adapters/claude/normalize.js'
import { recordedMessages, recordedThinking } from '../adapters/claude/recorded.test-helpers.js'
import { sdk } from '../adapters/claude/sdk-message.test-helpers.js'
import { SessionRecord, STREAM_FLUSH_CHARS, STREAM_FLUSH_MS, type SessionRecordHost } from './session-record.js'
import { SessionTable } from './session-core.js'
import { noModules } from './other-modules.test-helpers.js'

let store: Store
let rec: SessionRecord
const m = { id: 's', lastSeq: 0 } as SessionInfo

function open(file?: string) {
  store = new Store(file)
  store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  store.sessions.upsertSession({
    id: 's', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 's', autoNamed: false, state: 'idle',
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
  m.lastSeq = 0
  const meta = new Map([['s', m]])
  rec = new SessionRecord({ store, meta, writeSession: new SessionTable().writeSession } as unknown as SessionRecordHost, () => ({}) as never, noModules)
}
beforeEach(() => open())
afterEach(() => store.close())

const delta = (text: string, messageId?: string): NormalizedEvent =>
  ({ type: 'message_delta', sessionId: 's', role: 'assistant', text, ...(messageId ? { messageId } : {}) }) as NormalizedEvent
const texts = () => store.messages.loadMessages('s', 50).filter((r) => r.kind === 'text').map((r) => (r.payload as { text: string }).text)

describe('a streamed message', () => {
  it('grows in one row, and is written out and indexed when a boundary closes it', async () => {
    const first = rec.persistMessage(delta('Hel'), m)
    expect(rec.persistMessage(delta('lo'), m)).toBe(first)
    expect(await store.messages.searchMessages('Hello', 5)).toEqual([])
    rec.persistMessage({ type: 'turn_complete', sessionId: 's' } as NormalizedEvent, m)
    expect(rec.streams.has('s')).toBe(false)
    expect(texts()).toEqual(['Hello'])
    expect((await store.messages.searchMessages('Hello', 5)).map((h) => h.seq)).toEqual([first])
    expect(m.lastSeq).toBe(first)
  })

  it('hands its whole text to the reports once it closes, and a reasoning stream not at all', () => {
    const heard: [string, string][] = []
    rec.replies.set((sessionId, text) => heard.push([sessionId, text]))
    rec.persistMessage({ type: 'reasoning_delta', sessionId: 's', text: 'thinking' }, m)
    rec.persistMessage(delta('See [the plan]('), m)
    expect(heard).toEqual([])
    rec.persistMessage(delta('~/Centralu/reports/2026-12-15-plan/index.html).'), m)
    rec.closeStream('s')
    expect(heard).toEqual([['s', 'See [the plan](~/Centralu/reports/2026-12-15-plan/index.html).']])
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

it('a path a reply names is looked for in the index, and by a walk only when the index has none: a reply cut by a crash, a step of an agent, a path of two letters', () => {
  const walk = vi.spyOn(store.messages, 'replyTextsContaining')
  rec.persistMessage(delta('See [the plan](/work/a (1)/plan.html) and [this](ui). Also /work/end.html.'), m)
  rec.closeStream('s')
  for (const path of ['/work/a (1)/plan.html', '/work/end.html']) expect(rec.repliesName('s', path), path).toBe(true)
  expect(rec.repliesName('s', '')).toBe(false)
  expect(walk).not.toHaveBeenCalled()
  rec.persistMessage(delta('And /work/cut.html '), m)
  rec.flushStream('s', rec.streams.get('s')!)
  rec.streams.clear()
  store.messages.appendSubagentMessage('s', 'call', { role: 'assistant', kind: 'text', payload: { text: 'wrote /work/step.html and /work/\0.html' }, ts: 1 })
  for (const path of ['/work/cut.html', '/work/step.html', '/work/\0.html', 'ui']) expect(rec.repliesName('s', path), path).toBe(true)
  for (const path of ['/work/a (1)', 'plan.html', '/work/PLAN.html', '/work/\0']) expect(rec.repliesName('s', path), path).toBe(false)
})

it('a reply links every report the window finds in it, and no other', () => {
  const at = '/w/reports/2026-12-15-plan/index.html'
  const found = [
    `${at}에 있습니다`, `**${at}**`, `**${at}.**`, `“${at}”`, `**“${at}”**`, `「${at}」`, `‘${at}’`, `『${at}』`, `（${at}）`, `${at}.`, `${at}.Now the tests.`, `${at}。次`, `${at}:12`, `${at}#costs`, `[the plan](${at})`, `[**${at}**](${at})`, `See ${at}`, `\`${at}\``, `<${at}>`, `(${at})`,
  ]
  const others: [string, string[]][] = [
    ['[x](file:///w/reports/2026-12-15-a%20b/index.html)', ['file:///w/reports/2026-12-15-a%20b/index.html']],
    ['[x](</a b/reports/2026-12-15-c/index.html>)', ['b/reports/2026-12-15-c/index.html']],
    ['C:\\r\\reports\\2026-12-15-“d”\\index.html', ['C:\\r\\reports\\2026-12-15-“d”\\index.html']],
    ...['.bak', '.bak.', '-old', '_2', '5'].map((end): [string, string[]] => [at + end, []]),
  ]
  for (const [text, links] of [...found.map((text): [string, string[]] => [text, [at]]), ...others]) {
    store.messages.appendMessages([{ sessionId: 's', seq: 1, role: 'assistant', kind: 'text', payload: { text }, ts: 1 }])
    expect(writtenReports(text), text).toEqual(links)
    for (const path of new Set([at, ...links])) expect(rec.repliesName('s', path, linksReport), `${path} in ${text}`).toBe(links.includes(path))
  }
  expect(rec.repliesName('s', '', linksReport)).toBe(false)
  for (const piece of ['See ', `**${at}**`]) rec.persistMessage(delta(piece), m)
  expect(rec.repliesName('s', at, linksReport), 'while the reply is written').toBe(true)
})

describe("Claude's progress notes, from its stream and from its log (#3113)", () => {
  type Line = string | { callId: string }
  const recorded = recordedMessages('progress-note')
  const { thoughts, notes } = recordedThinking('progress-note')
  const withNotes = recorded.flatMap((r) => (r.type === 'assistant' && notes.some((n) => n.id === r.message.id) ? [r] : []))
  const oneResponse = withNotes.map((r) => sdk({ ...r, message: { ...r.message, id: 'one' } }))
  afterEach(() => __setSessionApiForTest(undefined))

  it.each([
    ['one note in a response, streamed', recorded],
    ['several notes in one response', oneResponse],
  ])('%s: a row each, right before its call, and the same lines both ways', async (_, messages) => {
    const stream = new ClaudeStreamNormalizer('s')
    for (const e of messages.flatMap((r) => stream.push(r))) rec.persistMessage(e, m)
    rec.closeStream('s')
    const live = store.messages.loadMessages('s', 200).flatMap(({ kind, payload }): Line[] => {
      const { text, callId } = payload as { text: string; callId: string }
      return kind === 'text' ? [text.trim()] : kind === 'tool_call' ? [{ callId }] : []
    })

    __setSessionApiForTest({ getSessionMessages: async () => messages.filter((r) => r.type === 'assistant' || r.type === 'user') })
    const readBack = (await readClaudeHistory('c1', '/repo', 200)).flatMap((h): Line[] =>
      h.role === 'assistant' ? [h.text] : h.role === 'system' && h.event.type === 'tool_call' ? [{ callId: h.event.callId }] : [],
    )

    expect(notes.length).toBeGreaterThan(1)
    for (const note of notes.map((n) => n.text.trim())) {
      const at = live.indexOf(note)
      expect(live.slice(at, at + 2)).toEqual([note, { callId: expect.any(String) }])
    }
    for (const thought of thoughts) expect(live).not.toContain(thought.text.trim())
    expect(readBack).toEqual(live)
  })
})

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
  afterEach(async () => {
    vi.useRealTimers()
    disk.close()
    await store.messages.stopSearches()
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
    for (let i = 1; i <= 3 * STREAM_FLUSH_CHARS + 5; i++) {
      const before = onDisk(seq)!
      const chunk = String.fromCharCode(97 + (i % 26))
      rec.persistMessage(delta(chunk), m)
      said += chunk
      const now = onDisk(seq)!
      if (now !== before) flushes++
      expect(said.startsWith(now)).toBe(true)
      expect(said.length - now.length).toBeLessThan(STREAM_FLUSH_CHARS)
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
    vi.setSystemTime(1_000_000 + 2 * STREAM_FLUSH_MS - 1)
    rec.persistMessage(delta('.'), m)
    expect(onDisk(seq)).toBe('slow answer arrives')
  })
})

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
    expect(new Set(seqs.filter((_, i) => order[i]!.method === 'item/agentMessage/delta').slice(0, first.length))).toEqual(new Set([1]))
    expect(m.lastSeq).toBe(4)
  })

  it('is taken back only by a chunk naming it, after a tool\'s row only', () => {
    rec.persistMessage(delta('a', 'm1'), m)
    rec.persistMessage(call, m)
    rec.persistMessage(delta('b', 'm1'), m)
    rec.persistMessage(call, m)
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

  it('is written out and searchable once the turn ends', async () => {
    const seq = rec.persistMessage(delta('needle', 'm1'), m)
    rec.persistMessage(delta(' is', 'm1'), m)
    rec.persistMessage(call, m)
    expect(texts()).toEqual(['needle is'])
    expect((await store.messages.searchMessages('needle is', 5)).map((h) => h.seq)).toEqual([seq])
    const writes = vi.spyOn(store.messages, 'appendMessages')
    rec.persistMessage(call, m)
    expect(writes.mock.calls.map(([rows]) => rows[0]!.kind)).toEqual(['tool_call'])
    writes.mockRestore()
    expect(rec.persistMessage(delta(' found', 'm1'), m)).toBe(seq)
    expect(m.lastSeq).toBe(seq! + 2)
    rec.persistMessage({ type: 'turn_complete', sessionId: 's' }, m)
    expect(rec.streams.has('s')).toBe(false)
    expect((await store.messages.searchMessages('needle is found', 5)).map((h) => h.seq)).toEqual([seq])
    expect(store.messages.loadMessages('s', 50)[0]!.payload).toMatchObject({ grewAfter: seq! + 2 })
  })
})

describe('a read of the messages while a reply is open (#3265)', () => {
  const read = async () => (await rec.loadMessages('s', 50)).map((r) => (r.payload as { text: string }).text)

  it('holds all that was said, and writes only what was not stored yet', async () => {
    const writes = vi.spyOn(store.messages, 'upsertMessageNoIndex')
    rec.persistMessage(delta('a'), m)
    expect(await read()).toEqual(['a'])
    rec.persistMessage(delta('b'), m)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(await Promise.all([read(), read(), read()])).toEqual([['ab'], ['ab'], ['ab']])
    expect(writes).toHaveBeenCalledTimes(2)
    for (const text of ['c', 'd', 'e']) rec.persistMessage(delta(text), m)
    expect(writes).toHaveBeenCalledTimes(2)
    writes.mockRestore()
  })

  it('still answers when the store refuses the write', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    rec.persistMessage(delta('a'), m)
    rec.persistMessage(delta('b'), m)
    const writes = vi.spyOn(store.messages, 'upsertMessageNoIndex').mockImplementation(() => {
      throw new Error('database or disk is full')
    })
    expect(await read()).toEqual(['a'])
    expect(said.mock.calls.flat().join()).toContain('database or disk is full')
    writes.mockRestore()
    expect(await read()).toEqual(['ab'])
    said.mockRestore()
  })
})
