import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { sessionLiveDefaults, type StoredMessage } from '@cc/protocol'
import { Store } from './store.js'
import { keepOldRun } from './store/kept-runs.test-helpers.js'
import { recordReads } from './stored-rows.test-helpers.js'

const RECORD = { projectId: 'p1', projectName: 'alpha', projectPath: '/tmp/p1', removeExternal: true, removeWorktree: true }
const LONG = '긴 글, ünïcödé, 𝒳 and 👩‍👩‍👧. '.repeat(3_000)
const IMAGE = Buffer.alloc(60_000, 7).toString('base64')

let s: Store
const db = () => (s as unknown as { db: Database.Database }).db

const session = (id: string) =>
  s.sessions.upsertSession({
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: `name of ${id}`, autoNamed: false, state: 'idle',
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })

const said = (sessionId: string, seq: number, text: string): StoredMessage => ({ sessionId, seq, role: 'user', kind: 'text', payload: { text }, ts: seq })
const step = (sessionId: string, call: string, text: string) =>
  s.messages.appendSubagentMessage(sessionId, call, { role: 'assistant', kind: 'text', payload: { type: 'message_delta', sessionId, role: 'assistant', text }, ts: 1 })

const ran = (sessionId: string) => ({ role: 'system' as const, kind: 'tool_result' as const, payload: { type: 'tool_result', sessionId, callId: 'c', ok: true, summary: LONG.slice(0, 2_000), output: LONG }, ts: 1 })

const filled = (id: string) => {
  session(id)
  s.messages.appendMessages([
    { sessionId: id, seq: 1, ...ran(id) },
    said(id, 2, LONG),
    { sessionId: id, seq: 3, role: 'system', kind: 'image', payload: { type: 'message_image', sessionId: id, mime: 'image/png', data: IMAGE }, ts: 3 },
    said(id, 4, '끝\u0000'),
  ])
  for (const call of ['call-b', 'call-a']) {
    for (const text of ['one', LONG]) step(id, call, text)
    s.messages.appendSubagentMessage(id, call, ran(id))
  }
}

const castSum = (table: string, owner: string, id: string) =>
  (db().prepare(`SELECT COUNT(*) as rows, COALESCE(SUM(LENGTH(CAST(payload AS BLOB))${table.startsWith('miniapp') ? '' : ' + COALESCE(LENGTH(output), 0)'}), 0) as bytes FROM ${table} WHERE ${owner} = ?`).get(id) as { rows: number; bytes: number })
const freshSum = (id: string) => {
  const messages = castSum('messages', 'session_id', id)
  return { messages: messages.rows, bytes: messages.bytes + castSum('subagent_messages', 'session_id', id).bytes }
}
const storedTrash = (id: string) => (db().prepare(`SELECT trash FROM sessions WHERE id = ?`).get(id) as { trash: string }).trash
const sizes = async (slice?: number) => Object.fromEntries((await s.trash.listTrash(slice)).map(({ id, messages, bytes }) => [id, { messages, bytes }]))

const PAYLOADS = /\bpayload\b/
async function payloadReads(work: () => Promise<unknown>) {
  const { reads, stop } = recordReads(s)
  try {
    await work()
  } finally {
    stop()
  }
  return reads.filter((r) => PAYLOADS.test(r.sql))
}

function onTurn(nth: number, act: () => void) {
  const real = globalThis.setImmediate
  let turns = 0
  vi.spyOn(globalThis, 'setImmediate').mockImplementation((cb: () => void) => {
    if (++turns === nth) act()
    return real(cb)
  })
}

beforeEach(() => {
  s = new Store(':memory:')
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'alpha' })
})
afterEach(() => {
  vi.restoreAllMocks()
  s.close()
})

describe('the size of an archived session', () => {
  it.each([1, 2, 4, 250])('kept in slices of %i is what a fresh sum of its messages and steps gives', async (slice) => {
    filled('s1')
    await s.subagentSteps.trash('s1')
    step('s1', 'call-c', 'after the move')
    await s.trash.trashSession('s1', RECORD, slice)
    const fresh = freshSum('s1')
    expect(fresh.bytes).toBeGreaterThan(5 * Buffer.byteLength(LONG) / 2)
    expect(JSON.parse(storedTrash('s1'))).toEqual({ ...RECORD, ...fresh, firstSeq: 1, lastSeq: 4 })
    expect(await sizes()).toEqual({ s1: fresh })
  })

  it('is kept at archiving, so the list reads no message', async () => {
    filled('s1')
    await s.trash.trashSession('s1', RECORD)
    expect(await payloadReads(() => s.trash.listTrash())).toEqual([])
  })

  it('that no archiving kept is worked out by the first list, one slice a query, and kept for the next', async () => {
    filled('s1')
    s.trash.deleteProject('p1')
    let first = {}
    const reads = await payloadReads(async () => (first = await sizes(2)))
    expect(first).toEqual({ s1: freshSum('s1') })
    expect(reads.map((r) => r.sql).filter((sql) => !/LIMIT \?$/.test(sql))).toEqual([])
    expect(reads.flatMap((r) => r.plan).filter((d) => !/^SEARCH .* USING INDEX .*>/.test(d))).toEqual([])
    let second = {}
    expect(await payloadReads(async () => (second = await sizes()))).toEqual([])
    expect(second).toEqual(first)
    s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'alpha' })
    filled('s2')
    s.trash.moveToTrash('s2', RECORD)
    expect(await payloadReads(() => s.trash.listTrash())).toHaveLength(2)
  })

  it('leaves the record and what an unknown field in it says as they were', async () => {
    filled('s1')
    s.trash.moveToTrash('s1', RECORD)
    db().prepare(`UPDATE sessions SET trash = json_set(trash, '$.ofANewerBuild', 'kept') WHERE id = 's1'`).run()
    const [row] = await s.trash.listTrash()
    expect(row!.record).toEqual(RECORD)
    expect(s.trash.trashedSession('s1')!.record).toEqual(RECORD)
    expect(JSON.parse(storedTrash('s1'))).toEqual({ ...RECORD, ofANewerBuild: 'kept', ...freshSum('s1'), firstSeq: 1, lastSeq: 4 })
  })

  it.each(['{"projectId":', ...['"messages":3', '"bytes":3', '"messages":"3","bytes":"9"'].map((said) => `{${said},"firstSeq":1,"lastSeq":4}`)])('is worked out when the record says %s', async (trash) => {
    filled('s1')
    s.trash.moveToTrash('s1', RECORD)
    db().prepare(`UPDATE sessions SET trash = ? WHERE id = 's1'`).run(trash)
    expect(await sizes()).toEqual({ s1: freshSum('s1') })
  })

  it('gives other work a turn between slices and between sessions', async () => {
    for (const id of ['s1', 's2', 's3']) {
      session(id)
      s.messages.appendMessages([said(id, 1, 'a'), said(id, 2, 'b'), said(id, 3, 'c')])
    }
    s.trash.deleteProject('p1')
    const turns = vi.spyOn(globalThis, 'setImmediate')
    await s.trash.listTrash(2)
    expect(turns).toHaveBeenCalledTimes(6)
  })

  it('is worked out once for two lists at once', async () => {
    filled('s1')
    s.trash.moveToTrash('s1', RECORD)
    let lists: unknown[] = []
    const reads = await payloadReads(async () => (lists = await Promise.all([sizes(), sizes()])))
    expect(lists).toEqual([{ s1: freshSum('s1') }, { s1: freshSum('s1') }])
    expect(reads).toHaveLength(2)
  })

  it('is worked out again after a try that failed', async () => {
    filled('s1')
    s.trash.moveToTrash('s1', RECORD)
    const prepare = vi.spyOn(db(), 'prepare').mockImplementationOnce(db().prepare.bind(db())).mockImplementationOnce(() => {
      throw new Error('disk I/O error')
    })
    await expect(s.trash.listTrash()).rejects.toThrow('disk I/O error')
    prepare.mockRestore()
    expect(await sizes()).toEqual({ s1: freshSum('s1') })
  })

  it('is not written for a session deleted for good between two slices, which leaves the list too', async () => {
    filled('s1')
    filled('s2')
    s.trash.deleteProject('p1')
    let purged: Promise<boolean> | undefined
    onTurn(1, () => {
      purged = s.trash.purgeSession('s1')
    })
    const listed = await Promise.all([sizes(2), sizes(2)])
    expect(await purged).toBe(true)
    expect(listed).toEqual([{ s2: freshSum('s2') }, { s2: freshSum('s2') }])
    expect(s.trash.trashedIds()).toEqual(new Set(['s2']))
  })

  const late = () => s.messages.appendMessages([said('s1', 5, LONG), said('s1', 6, 'late')])
  it('follows a conversation written late, after it was kept and while it is worked out', async () => {
    filled('s1')
    await s.trash.trashSession('s1', RECORD)
    late()
    expect(await sizes()).toEqual({ s1: freshSum('s1') })
    filled('s2')
    s.trash.moveToTrash('s2', RECORD)
    onTurn(3, () => s.messages.appendMessages([said('s2', 5, LONG)]))
    await sizes(2)
    expect(await sizes()).toEqual({ s1: freshSum('s1'), s2: freshSum('s2') })
  })

  it.each([
    ['in its messages, the first ones gone', 1, { messages: 2 }, [3, 4]],
    ['in its steps, all messages gone', 4, { messages: 0 }, []],
  ])('is that of what is left when a deletion for good stopped %s, and the entry still opens and goes', async (_where, turn, left, seqs) => {
    filled('s1')
    await s.trash.trashSession('s1', RECORD)
    onTurn(turn, () => {
      throw new Error('stopped')
    })
    await expect(s.trash.purgeSession('s1', 2)).rejects.toThrow('stopped')
    vi.restoreAllMocks()
    expect(freshSum('s1')).toMatchObject(left)
    expect(freshSum('s1').bytes).toBeGreaterThan(0)
    expect(await sizes()).toEqual({ s1: freshSum('s1') })
    expect(await payloadReads(() => s.trash.listTrash())).toEqual([])
    expect(s.messages.loadMessages('s1').map((m) => m.seq)).toEqual(seqs)
    expect(await s.trash.purgeSession('s1')).toBe(true)
    expect([await s.trash.listTrash(), freshSum('s1')]).toEqual([[], { messages: 0, bytes: 0 }])
  })

  it('is that of what is left when a deletion for good stopped twice in its steps', async () => {
    filled('s1')
    s.trash.moveToTrash('s1', RECORD)
    for (const turn of [3, 1]) {
      onTurn(turn, () => {
        throw new Error('stopped')
      })
      await expect(s.trash.purgeSession('s1', 2)).rejects.toThrow('stopped')
      vi.restoreAllMocks()
      expect(await sizes()).toEqual({ s1: freshSum('s1') })
    }
    expect(freshSum('s1')).toEqual({ messages: 0, bytes: expect.any(Number) as number })
    expect(castSum('subagent_messages', 'session_id', 's1').rows).toBe(2)
  })

  it('counts the archived steps whose deletion was running when it was archived: that deletion stops', async () => {
    filled('s1')
    await s.subagentSteps.trash('s1')
    const purging = s.subagentSteps.purge('s1', Number.MAX_SAFE_INTEGER, 1)
    await s.trash.trashSession('s1', RECORD)
    expect(await purging).toBe(false)
    expect(castSum('subagent_messages', 'session_id', 's1').rows).toBe(5)
    expect(await sizes()).toEqual({ s1: freshSum('s1') })
  })

  it('of one archived while the list works others out is in the list', async () => {
    filled('s1')
    filled('s2')
    s.trash.moveToTrash('s1', RECORD)
    onTurn(1, () => s.trash.moveToTrash('s2', RECORD))
    expect(await sizes(2)).toEqual({ s1: freshSum('s1'), s2: freshSum('s2') })
  })
})

describe('the size of subagent steps and of kept runs', () => {
  const stepsOf = (id: string, trashed: boolean) => {
    const { runs, steps, bytes } = db()
      .prepare(`SELECT COUNT(DISTINCT parent_call_id) as runs, COUNT(*) as steps, SUM(LENGTH(CAST(payload AS BLOB)) + COALESCE(LENGTH(output), 0)) as bytes FROM subagent_messages
                WHERE session_id = ? AND trashed_at IS ${trashed ? 'NOT ' : ''}NULL`)
      .get(id) as { runs: number; steps: number; bytes: number }
    return { sessionId: id, runs, steps, bytes }
  }

  it.each([1, 2, 250])('steps in slices of %i add up to a fresh sum, those in the session archive apart from those under their cards', async (slice) => {
    filled('s1')
    filled('s2')
    await s.subagentSteps.trash('s1')
    step('s1', 'call-a', LONG)
    step('s1', 'call-a', 'again')
    await s.subagentSteps.trash('s1')
    step('s1', 'call-d', 'live')
    expect(await s.subagentSteps.listTrashed(slice)).toEqual([expect.objectContaining(stepsOf('s1', true))])
    expect(await s.subagentSteps.listHeld(slice)).toEqual([expect.objectContaining(stepsOf('s2', false)), expect.objectContaining(stepsOf('s1', false))])
  })

  it('steps under their cards are listed largest first, and equal ones by the newest session', async () => {
    for (const [id, text] of [['s1', LONG], ['s2', 'a'], ['s3', 'a']] as const) {
      session(id)
      step(id, 'call', text)
    }
    expect((await s.subagentSteps.listHeld()).map((r) => r.sessionId)).toEqual(['s1', 's3', 's2'])
  })

  it('steps are read one slice a query, through an index, with a turn for other work after each session, and only of the sessions listed', async () => {
    for (const id of ['s1', 's2', 's3']) filled(id)
    await s.subagentSteps.trash('s1')
    s.trash.moveToTrash('s3', RECORD)
    const turns = vi.spyOn(globalThis, 'setImmediate')
    const reads = await payloadReads(async () => {
      await s.subagentSteps.listHeld()
      await s.subagentSteps.listTrashed()
    })
    expect(turns).toHaveBeenCalledTimes(2)
    const sums = reads.filter((r) => r.sql.includes('payload'))
    expect(sums).toHaveLength(2)
    for (const r of sums) expect([r.sql.endsWith('LIMIT ?'), r.plan]).toEqual([true, [expect.stringMatching(/^SEARCH .* USING INDEX subagent_messages_trash .*>/)]])
  })

  it('a session whose steps are deleted, or that is archived, while they are added up is not listed', async () => {
    for (const id of ['s1', 's2', 's3']) {
      filled(id)
      await s.subagentSteps.trash(id)
    }
    onTurn(1, () => {
      void s.subagentSteps.purge('s1', Number.MAX_SAFE_INTEGER)
      s.trash.moveToTrash('s2', RECORD)
    })
    expect((await s.subagentSteps.listTrashed(2)).map((r) => r.sessionId)).toEqual(['s3'])
  })

  it('steps moved while they are added up are in the list once, or not at all', async () => {
    filled('s1')
    await s.subagentSteps.trash('s1')
    onTurn(1, () => void s.subagentSteps.restore('s1'))
    expect(await s.subagentSteps.listTrashed(2)).toEqual([])
    vi.restoreAllMocks()
    await s.subagentSteps.trash('s1')
    onTurn(1, () => {
      void s.subagentSteps.restore('s1')
      void s.subagentSteps.trash('s1')
    })
    expect(await s.subagentSteps.listTrashed(2)).toEqual([expect.objectContaining(stepsOf('s1', true))])
  })

  it('a kept run counts its request, answer, output, messages and steps, with a turn for other work after each', async () => {
    filled('s1')
    for (const runId of ['run1', 'run2']) {
      s.appRuns.beginAppRun({
        id: runId, projectId: 'p1', appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'session', callerSessionId: null,
        parentRunId: null, status: 'running', durationMs: null, argsDigest: 'd', argsSummary: 'x', error: null, createdAt: 1, sessionId: 's1',
      })
      s.appRuns.endAppRun(runId, { status: 'ok', durationMs: 5, error: null, agent: { request: LONG, answer: '답', output: runId === 'run1' ? null : '"출력"' } })
      keepOldRun(s, { runId, sessionId: 's1', sessionName: 'Notes', appName: 'Notes', projectName: 'alpha', tool: 'claude', keptAt: 9 })
    }
    const fresh = (runId: string) => {
      const { bytes } = db().prepare(`SELECT LENGTH(CAST(request AS BLOB)) + LENGTH(CAST(answer AS BLOB)) + COALESCE(LENGTH(CAST(output AS BLOB)), 0) as bytes FROM miniapp_run_records WHERE run_id = ?`).get(runId) as { bytes: number }
      const messages = castSum('miniapp_run_messages', 'run_id', runId)
      return [runId, messages.rows, bytes + messages.bytes + castSum('miniapp_run_subagent_messages', 'run_id', runId).bytes]
    }
    const turns = vi.spyOn(globalThis, 'setImmediate')
    const listed = await s.keptRuns.listKeptRuns()
    expect(turns).toHaveBeenCalledTimes(2)
    expect(listed.map((r) => [r.runId, r.messages, r.bytes])).toEqual([fresh('run2'), fresh('run1')])
    expect((await s.keptRuns.listKeptRuns(1)).map((r) => r.bytes)).toEqual(listed.map((r) => r.bytes))
  })
})
