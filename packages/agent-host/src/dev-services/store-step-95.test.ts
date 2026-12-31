import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { SLOW } from '../../../../tooling/test-timing.js'
import { realOs } from '../os/real.js'
import { Store } from './store.js'
import { all, close, open, session, storeFile } from './store-mirrored-names.test-helpers.js'
import { storedRows } from './stored-rows.test-helpers.js'

const LONG = `${'compiling the 은하 module…\n'.repeat(300)}error: the conclusion is at the end 🪐`
const CUT_EMOJI = `${'x'.repeat(1999)}🪐 and the rest`
const LAUNCH = 'toolu_1'

const result = (output: unknown, summary = typeof output === 'string' ? output.slice(0, 2000) : 'said') => ({ type: 'tool_result', sessionId: 'one', callId: 'c', ok: true, summary, ...(output === undefined ? {} : { output }) })

const PACKED = { long: result(LONG), short: result('all green'), empty: result('', ''), noted: { ...result(LONG), cut: true } }
const LEFT = {
  broken: '{"type":"tool_result","summary":"said","output":"said and mo',
  'an emoji cut in two': JSON.stringify(result(CUT_EMOJI)),
  'a summary of other words': JSON.stringify(result(LONG, 'Built the module')),
  'spaced by another writer': JSON.stringify(result(LONG), null, 1),
  'an output that is no text': JSON.stringify(result({ lines: 3 })),
  'no output': JSON.stringify(result(undefined)),
  'a list': '["output"]',
}
const TEXTS = [...Object.values(PACKED).map((p) => JSON.stringify(p)), ...Object.values(LEFT)]

function at94(): string {
  const file = storeFile()
  const s = open(94, file)
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  session(s, 'one', null)
  const message = s.raw.prepare(`INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES ('one', ?, 'system', ?, ?, 1)`)
  const step = s.raw.prepare(`INSERT INTO subagent_messages (session_id, parent_call_id, seq, role, kind, payload, ts) VALUES ('one', '${LAUNCH}', ?, 'system', 'tool_result', ?, 1)`)
  TEXTS.forEach((text, i) => {
    message.run(i + 1, 'tool_result', text)
    step.run(i + 1, text)
  })
  message.run(TEXTS.length + 1, 'text', JSON.stringify(result(LONG)))
  close(s)
  return file
}

const TABLES = ['messages', 'subagent_messages'] as const
const texts = (s: Store, table: (typeof TABLES)[number]) =>
  (s as unknown as { db: Database.Database }).db.prepare<unknown[], { payload: string; output: Buffer | null }>(`SELECT payload, output FROM ${table} ORDER BY seq`).all()
const bytes = (s: Store) => ['page_count', 'page_size'].reduce((n, name) => n * Number((s as unknown as { db: Database.Database }).db.pragma(name, { simple: true })), 1)
const onDisk = (free: number | null) => {
  const os = realOs()
  return { ...os, files: { ...os.files, freeBytesSync: () => free } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('store step 95: an output is stored once, packed beside its card', () => {
  it('packs every output of both tables, and each reads back whole', () => {
    const file = at94()
    const s = open(95, file)
    const count = Object.keys(PACKED).length
    for (const table of TABLES) {
      const rows = texts(s, table)
      expect(rows.slice(0, count).map((r) => ['output' in (JSON.parse(r.payload) as object), Buffer.isBuffer(r.output)])).toEqual(Array(count).fill([false, true]))
      expect(rows[0]?.output?.length).toBeLessThan(LONG.length / 10)
    }
    for (const launch of [undefined, LAUNCH]) expect(storedRows(s, 'one', launch).slice(0, count).map((r) => r.payload)).toEqual(Object.values(PACKED))
    expect(all(s, `SELECT seq, role, kind, ts FROM messages ORDER BY seq`)).toEqual(TEXTS.map((_, i) => ({ seq: i + 1, role: 'system', kind: 'tool_result', ts: 1 })).concat({ seq: TEXTS.length + 1, role: 'system', kind: 'text', ts: 1 }))
  })

  it.each(Object.entries(LEFT))('leaves a row it cannot give back exactly as it was: %s', (_, text) => {
    const s = open(95, at94())
    const place = TEXTS.indexOf(text)
    for (const table of TABLES) expect(texts(s, table)[place]).toEqual({ payload: text, output: null })
    expect(texts(s, 'messages').at(-1)).toEqual({ payload: JSON.stringify(result(LONG)), output: null })
  })

  it('leaves a store the build before it writes with its own statement, and what it writes over a packed output is what counts', () => {
    const file = at94()
    close(open(95, file))
    const before = open(94, file)
    expect(before.migrationsRun).toBe(0)
    const written = before.raw.prepare(
      `INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES ('one', ?, 'system', 'tool_result', ?, 1)
       ON CONFLICT(session_id, seq) DO UPDATE SET role = excluded.role, kind = excluded.kind, payload = excluded.payload, ts = excluded.ts`,
    )
    for (const seq of [1, 99]) written.run(seq, JSON.stringify(result('by the older build')))
    close(before)
    const rows = storedRows(open(95, file), 'one')
    expect([rows[0], rows.at(-1)].map((r) => r?.payload)).toEqual([result('by the older build'), result('by the older build')])
  })

  it('has every writer pack the output it is given', () => {
    const s = open(95, at94())
    const row = (seq: number, output: string) => ({ sessionId: 'one', seq, role: 'system' as const, kind: 'tool_result' as const, payload: result(output), ts: 2 })
    s.messages.appendMessages([row(201, LONG)])
    s.messages.upsertMessageNoIndex(row(202, LONG))
    s.messages.appendSubagentMessage('one', LAUNCH, row(0, LONG))
    const added = [...texts(s, 'messages').slice(-2), ...texts(s, 'subagent_messages').slice(-1)]
    expect(added.map((r) => [r.payload, Buffer.isBuffer(r.output)])).toEqual(Array(3).fill([JSON.stringify({ ...result(LONG), output: undefined }), true]))
    expect([...storedRows(s, 'one').slice(-2), ...storedRows(s, 'one', LAUNCH).slice(-1)].map((r) => r.payload)).toEqual(Array(3).fill(result(LONG)))
    s.messages.upsertMessageNoIndex(row(202, 'shorter'))
    expect(storedRows(s, 'one').at(-1)?.payload).toEqual(result('shorter'))
  })

  it('measures what the session archive holds again, since the rows are smaller now', async () => {
    const file = at94()
    const before = open(94, file)
    before.raw.prepare(`UPDATE sessions SET deleted_at = 1, trash = ? WHERE id = 'one'`).run(JSON.stringify({ messages: TEXTS.length + 1, bytes: 9_999_999, firstSeq: 1, lastSeq: TEXTS.length + 1 }))
    close(before)
    const [held] = await open(95, file).trash.listTrash()
    expect(held).toMatchObject({ messages: TEXTS.length + 1 })
    expect(held?.bytes).toBeLessThan(9_999_999)
  })

  it('waits below twice the size of the store, reads the same meanwhile, and at a start with the room packs once and makes the file smaller', { timeout: 60_000 * SLOW }, () => {
    const file = at94()
    const before = open(94, file)
    const put = before.raw.prepare(`INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES ('one', ?, 'system', 'tool_result', ?, 1)`)
    const short = Array.from({ length: 14_000 }, (_, i) => JSON.stringify(result(`${i} `.repeat(1_500).slice(0, 1_500))))
    before.raw.transaction(() => short.forEach((text, i) => put.run(1_000 + i, text)))()
    const size = bytes(before)
    close(before)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const timesSaid = (words: RegExp) => said.mock.calls.filter(([line]) => words.test(String(line))).length
    const outputs = (s: Store) => [storedRows(s, 'one'), storedRows(s, 'one', LAUNCH)].map((rows) => rows.map((r) => r.payload))
    const packed = (s: Store) => TABLES.map((table) => texts(s, table).filter((r) => r.output !== null).length)

    const waiting = new Store(file, onDisk(2 * size - 1))
    expect(waiting.schemaVersion).toBe(waiting.latestKnownVersion)
    expect(texts(waiting, 'messages').map((r) => r.payload)).toEqual([...TEXTS, JSON.stringify(result(LONG)), ...short])
    expect(packed(waiting)).toEqual([0, 0])
    const [said1 = [], steps1 = []] = outputs(waiting)
    const row = (seq: number) => ({ sessionId: 'one', seq, role: 'system' as const, kind: 'tool_result' as const, payload: result(LONG), ts: 2 })
    waiting.messages.appendMessages([row(20_001), row(20_002)])
    waiting.messages.appendSubagentMessage('one', LAUNCH, row(0))
    expect(packed(waiting)).toEqual([2, 1])
    waiting.close()
    const older = open(94, file)
    older.raw.prepare(`UPDATE messages SET payload = ? WHERE seq = 20002`).run(JSON.stringify(result('by the older build')))
    const twice = 2 * bytes(older)
    close(older)

    const still = new Store(file, onDisk(twice - 1))
    const meanwhile = outputs(still)
    expect(meanwhile).toEqual([[...said1, result(LONG), result('by the older build')], [...steps1, result(LONG)]])
    still.close()
    expect([timesSaid(/stay as they are until a start with .* free on the disk/), timesSaid(/vacuumed/)]).toEqual([2, 0])

    const roomy = new Store(file, onDisk(twice))
    expect(roomy.migrationsRun).toBe(1)
    expect(outputs(roomy)).toEqual(meanwhile)
    const each = Object.keys(PACKED).length
    expect(packed(roomy)).toEqual([each + short.length + 2, each + 1])
    expect(texts(roomy, 'messages').at(-1)?.payload).not.toContain('"output"')
    expect(bytes(roomy)).toBeLessThan(size * 0.7)
    roomy.close()

    const after = new Store(file, onDisk(0))
    expect(after.migrationsRun).toBe(0)
    expect(outputs(after)).toEqual(meanwhile)
    after.close()
    expect([timesSaid(/stay as they are/), timesSaid(/vacuumed/)]).toEqual([2, 1])
  })
})
