/**
 * #378: the record an older build kept of a deleted app-agent session, with the conversation and its subagents' steps (#222),
 * is listed with what it holds and goes with its purge or the run log's retention. No build keeps one now (design §7).
 */
import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from './store.js'
import { keepOldRun } from './store/kept-runs.test-helpers.js'

const KEEP_ALL = { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false }

const seeded = () => {
  const s = new Store(':memory:')
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  s.sessions.upsertSession({
    id: 's1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'Notes · agent 10:00', autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'safe', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: 'notes', ...sessionLiveDefaults(),
  })
  s.appRuns.beginAppRun({
    id: 'run1', projectId: 'p1', appId: 'notes', kind: 'broker', tool: 'run_agent', callerKind: 'session', callerSessionId: null,
    parentRunId: null, status: 'running', durationMs: null, argsDigest: 'd', argsSummary: 'x', error: null, createdAt: 1, sessionId: 's1',
  })
  s.appRuns.endAppRun('run1', { status: 'ok', durationMs: 5, error: null, agent: { request: 'Research it.', answer: 'Done.', output: null } })
  s.messages.appendMessages([
    { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: 'Research it.' }, ts: 1 },
    {
      sessionId: 's1', seq: 2, role: 'system', kind: 'tool_call',
      payload: { type: 'tool_call', sessionId: 's1', callId: 'toolu_agent', summary: { tool: 'Agent', title: 'Research', paths: [] } },
      ts: 2,
    },
    { sessionId: 's1', seq: 3, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 3 },
  ])
  for (const text of ['look at the tests', 'tested twice'])
    s.messages.appendSubagentMessage('s1', 'toolu_agent', { role: 'assistant', kind: 'text', payload: { type: 'message_delta', sessionId: 's1', role: 'assistant', text }, ts: 2 })
  return s
}
const db = (s: Store) => (s as unknown as { db: Database.Database }).db
const count = (s: Store, sql: string) => (db(s).prepare(sql).get() as { n: number }).n
const keep = (s: Store) => keepOldRun(s, { runId: 'run1', sessionId: 's1', sessionName: 'Notes · agent 10:00', appName: 'Notes', projectName: 'p1', tool: 'claude', keptAt: 9 })

describe('the record of a deleted app-agent session (#378)', () => {
  it('lists what the record holds, its steps included, and its purge deletes them', async () => {
    const s = seeded()
    keep(s)
    await s.trash.trashSession('s1', KEEP_ALL)
    await s.trash.purgeSession('s1')
    const steps = db(s).prepare(`SELECT payload FROM app_run_subagent_messages WHERE run_id = 'run1'`).all() as { payload: string }[]
    expect(steps).toHaveLength(2)
    // The session archive counts what the steps take too
    const [listed] = s.keptRuns.listKeptRuns()
    expect(listed!.bytes).toBeGreaterThan(steps.reduce((n, r) => n + Buffer.byteLength(r.payload), 0))

    expect(s.keptRuns.purgeKeptRuns(['run1'])).toBe(1)
    expect(count(s, `SELECT COUNT(*) as n FROM app_run_subagent_messages`)).toBe(0)
    s.close()
  })

  it('the run log’s retention takes the steps with the record', () => {
    const s = seeded()
    keep(s)
    s.appRuns.pruneAppRuns(10)
    expect([count(s, `SELECT COUNT(*) as n FROM app_run_records`), count(s, `SELECT COUNT(*) as n FROM app_run_subagent_messages`)]).toEqual([0, 0])
    s.close()
  })
})
