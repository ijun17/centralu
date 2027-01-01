import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppRun, ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { storeRunLedger, Miniapps } from './miniapps/miniapps.test-helpers.js'
import type { MiniappRef } from './miniapps/port.js'
import { PROJECT_MINIAPPS, fakeBrokerHost, plantMiniapp, until } from './miniapps/runtime/test-helpers.js'
import { Store } from './dev-services/store.js'
import { testHost } from './test-host.js'
import { createRpcHandler } from './rpc.js'
import { DAY_MS } from './kernel/time-constants.js'

const FIXTURE = fileURLToPath(new URL('./miniapps/runtime/test-fixtures/app.mjs', import.meta.url))
const SECRET = 'tok-9f8e7d6c5b4a'

let fixture = ''
let dataRoot = ''
let projRoot = ''
let store: Store
let rt: Miniapps

const ref: MiniappRef = { projectId: 'p1', appId: 'notes' }
const sentRun = () =>
  until(() => [...(rt as unknown as { calls: { openRuns: Map<string, unknown> } }).calls.openRuns.keys()][0], (id) => id !== undefined) as Promise<string>
const runs = () => rt.runs(ref, 500) as AppRun[]
const byId = (id: string) => runs().find((r) => r.id === id)!

const make = () => {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
    runs: storeRunLedger(store),
  })
  rt.refresh()
  return rt
}

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-apps-runs-')))
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes', {
    server: { command: process.execPath, args: [FIXTURE, '--mode', 'mediation'] },
    secrets: ['FIXTURE_SECRET'],
    uses: { agent: true },
  })
  store = new Store()
})

afterEach(async () => {
  await rt?.dispose()
  store.close()
  rmSync(fixture, { recursive: true, force: true })
})

describe('one entry per call', () => {
  it('records who called it (view, session, or app), which tool, and how it ended — a rejection is one entry too', async () => {
    make()
    const view = await rt.call(ref, 'echo', { text: 'hi' }, { kind: 'view' })
    const session = await rt.call(ref, 'fail', {}, { kind: 'session', sessionId: 's-42' })
    const refused = await rt.call(ref, 'model_only', {}, { kind: 'view' })

    expect(byId(view.runId)).toMatchObject({
      tool: 'echo', callerKind: 'view', callerSessionId: null, parentRunId: null, status: 'ok', error: null,
      argsSummary: '{"text":"hi"}', projectId: 'p1', appId: 'notes',
    })
    expect(byId(view.runId).durationMs).toBeGreaterThanOrEqual(0)
    expect(byId(view.runId).argsDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(byId(session.runId)).toMatchObject({ callerKind: 'session', callerSessionId: 's-42', status: 'error', error: 'the thing failed' })
    expect(byId(refused.runId)).toMatchObject({ status: 'rejected', error: expect.stringContaining('visibility') })
  })

  it('the parent run id remains as a chain (caller=app)', async () => {
    make()
    const ac = new AbortController()
    const parent = rt.call(ref, 'slow', {}, { kind: 'session', sessionId: 's1' }, { signal: ac.signal })
    const parentId = await sentRun()
    const child = await rt.call(ref, 'echo', { text: 'x' }, { kind: 'app', parentRunId: parentId })
    expect(byId(child.runId)).toMatchObject({ callerKind: 'app', parentRunId: parentId })
    ac.abort()
    await parent
  })

  it('is running while it runs, and closes as cancelled if cancelled', async () => {
    make()
    const ac = new AbortController()
    const p = rt.call(ref, 'slow', {}, { kind: 'session', sessionId: 's1' }, { signal: ac.signal })
    const sent = await sentRun()
    expect(byId(sent)).toMatchObject({ status: 'running', durationMs: null })
    ac.abort()
    const out = await p
    expect(byId(out.runId)).toMatchObject({ status: 'cancelled' })
  })

  it('a call cancelled while the app is still starting is never sent to the app, and closes as cancelled', async () => {
    make()
    const ac = new AbortController()
    const t0 = Date.now()
    const p = rt.call(ref, 'slow', {}, { kind: 'session', sessionId: 's1' }, { signal: ac.signal })
    ac.abort()
    const out = await p
    expect(out.status).toBe('cancelled')
    expect(byId(out.runId).status).toBe('cancelled')
    expect(Date.now() - t0).toBeLessThan(2_000)
  })

  it('the hash of the arguments does not depend on key order — so "failed again with the same input" can be counted', async () => {
    make()
    const a = await rt.call(ref, 'echo', { text: 'same', extra: 1 }, { kind: 'view' })
    const b = await rt.call(ref, 'echo', { extra: 1, text: 'same' }, { kind: 'view' })
    expect(byId(a.runId).argsDigest).toBe(byId(b.runId).argsDigest)
  })

  it('a long argument keeps only its summary', async () => {
    make()
    const out = await rt.call(ref, 'echo', { text: 'y'.repeat(1000) }, { kind: 'view' })
    const row = byId(out.runId)
    expect(row.argsSummary.length).toBeLessThanOrEqual(201)
    expect(row.argsSummary.endsWith('…')).toBe(true)
  })
})

describe('a read a screen makes itself', () => {
  const VIEW = { kind: 'view' } as const
  const read = { mode: 'none', tool: 'run_agent' }
  const calls = () => runs().filter((r) => r.kind === 'tool').map((r) => [r.tool, r.callerKind, r.status]).reverse()

  it('leaves no run when it ends well, the first call of a stopped mini app included', async () => {
    make()
    for (let i = 0; i < 2; i++) expect((await rt.call(ref, 'ask_broker_read', read, VIEW)).status).toBe('ok')
    expect(calls()).toEqual([])
  })

  it('leaves none beside the runs of the same read by an agent or another mini app, and of tools marked as changing something or not marked', async () => {
    make()
    await rt.call(ref, 'ask_broker_read', read, VIEW)
    await rt.call(ref, 'ask_broker_read', read, { kind: 'session', sessionId: 's1' })
    await rt.call(ref, 'ask_broker', read, VIEW)
    const ac = new AbortController()
    const parent = rt.call(ref, 'slow', {}, VIEW, { signal: ac.signal })
    const parentId = await sentRun()
    expect(byId(parentId)).toMatchObject({ callerKind: 'view', status: 'running' })
    await rt.call(ref, 'ask_broker_read', read, { kind: 'app', parentRunId: parentId })
    ac.abort()
    await parent
    expect(calls()).toEqual([
      ['ask_broker_read', 'session', 'ok'],
      ['ask_broker', 'view', 'ok'],
      ['slow', 'view', 'cancelled'],
      ['ask_broker_read', 'app', 'ok'],
    ])
  })

  it('leaves only the one that failed, with what was asked and answered', async () => {
    make()
    await rt.call(ref, 'ask_broker_read', read, VIEW)
    const failed = await rt.call(ref, 'ask_broker_read', { mode: 'unknown' }, VIEW)
    expect(byId(failed.runId)).toMatchObject({ callerKind: 'view', status: 'error', argsSummary: '{"mode":"unknown"}', failure: { args: '{"mode":"unknown"}', result: expect.stringContaining('Input validation error') } })
    expect(calls()).toEqual([['ask_broker_read', 'view', 'error']])
  })

  it('leaves none while it runs, and one with its own start when it is cancelled; what it asked of Centralu is listed without it', async () => {
    make()
    rt.attachBrokerHost(fakeBrokerHost({ startAgent: () => new Promise(() => {}) }))
    const ac = new AbortController()
    const before = Date.now()
    const pending = rt.call(ref, 'ask_broker_read', { mode: 'run', tool: 'run_agent' }, VIEW, { signal: ac.signal })
    const id = await sentRun()
    await until(runs, (l) => l.length > 0)
    const reached = Date.now()
    expect(runs().map((r) => [r.tool, r.status, r.parentRunId])).toEqual([['run_agent', 'running', id]])
    ac.abort()
    expect((await pending).status).toBe('cancelled')
    expect(byId(id)).toMatchObject({ tool: 'ask_broker_read', status: 'cancelled' })
    expect(byId(id).createdAt).toBeGreaterThanOrEqual(before)
    expect(byId(id).createdAt).toBeLessThanOrEqual(reached)
  })
})

describe('a secret value is nowhere in the record', () => {
  it('the summary, hash, failure text, and reason are all left only after redaction', async () => {
    make()
    rt.setSecret(ref, 'FIXTURE_SECRET', SECRET)
    const ok = await rt.call(ref, 'echo', { text: `token ${SECRET}` }, { kind: 'view' })
    const failed = await rt.call(ref, 'fail', { note: `with ${SECRET}` }, { kind: 'view' })

    const all = JSON.stringify(runs())
    expect(all).not.toContain(SECRET)
    expect(byId(ok.runId).argsSummary).toBe('{"text":"token [redacted:FIXTURE_SECRET]"}')
    expect(byId(failed.runId).failure?.args).toBe('{"note":"with [redacted:FIXTURE_SECRET]"}')
    const again = await rt.call(ref, 'echo', { text: 'token [redacted:FIXTURE_SECRET]' }, { kind: 'view' })
    expect(byId(again.runId).argsDigest).toBe(byId(ok.runId).argsDigest)
  })
})

describe('only the most recent 20 failed inputs keep their original text', () => {
  it('a success has no original text, and a failure keeps its original text and result, up to 20 per app', async () => {
    make()
    const ok = await rt.call(ref, 'echo', { text: 'fine' }, { kind: 'view' })
    expect(byId(ok.runId).failure).toBeNull()

    const failedIds: string[] = []
    for (let i = 0; i < 22; i++) failedIds.push((await rt.call(ref, 'fail', { attempt: i }, { kind: 'view' })).runId)

    const first = byId(failedIds[21]!)
    expect(first.failure?.args).toBe('{"attempt":21}')
    expect(JSON.parse(first.failure!.result!)).toMatchObject({ isError: true, content: [{ type: 'text', text: 'the thing failed' }] })
    expect(failedIds.filter((id) => byId(id).failure !== null)).toHaveLength(20)
    expect(byId(failedIds[0]!).failure).toBeNull()
    expect(byId(failedIds[1]!).failure).toBeNull()
    expect(byId(failedIds[0]!).status).toBe('error')
  })
})

describe('cleanup at startup', () => {
  const row = (id: string, createdAt: number, status = 'ok') => ({
    id, projectId: 'p1', appId: 'notes', kind: 'tool', tool: 'echo', callerKind: 'view', callerSessionId: null, parentRunId: null,
    status, durationMs: 1, argsDigest: 'x', argsSummary: '{}', error: null, createdAt, sessionId: null,
  })

  it('a record older than 30 days and its original text are swept, while what is within that window remains', () => {
    store.appRuns.beginAppRun(row('old', Date.now() - 31 * DAY_MS, 'error'))
    store.appRuns.keepAppRunFailure({ runId: 'old', projectId: 'p1', appId: 'notes', args: '{}', result: null, createdAt: Date.now() - 31 * DAY_MS }, 20)
    store.appRuns.beginAppRun(row('recent', Date.now() - 29 * DAY_MS))
    make()
    expect(runs().map((r) => r.id)).toEqual(['recent'])
  })

  it('a run that never saw its own end (the host died) closes as error — so it never appears to be running forever', () => {
    store.appRuns.beginAppRun(row('orphan', Date.now() - 1000, 'running'))
    make()
    expect(byId('orphan')).toMatchObject({ status: 'error', error: 'the host stopped before this call finished' })
  })
})

describe('RPC and project deletion', () => {
  it('miniapps.runs returns the record, and deleting a project also erases the records for its apps', async () => {
    const adapters = new Map<ToolName, AgentAdapter>()
    const mgr = testHost(store, adapters, () => {})
    const { id } = await mgr.projects.creation.addProject(projRoot)
    store.projects.setProjectTrusted(id, true)
    rt = new Miniapps({
      projects: () => store.projects.projectRoots(),
      dataRoot,
      reservedIds: [],
      timing: { probeTimeoutMs: 3_000 },
      runs: storeRunLedger(store),
    })
    rt.refresh()
    const rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
    await rpc('miniapps.invoke', { appId: 'notes', projectId: id, name: 'echo', args: { text: 'via rpc' } })

    const listed = (await rpc('miniapps.runs', { appId: 'notes', projectId: id })) as AppRun[]
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ callerKind: 'view', status: 'ok', argsSummary: '{"text":"via rpc"}' })

    await rpc('projects.delete', { projectId: id })
    expect(store.appRuns.listAppRuns(id, 'notes', 10)).toEqual([])
  })
})
