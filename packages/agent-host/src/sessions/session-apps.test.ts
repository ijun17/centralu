import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../tools/app-call-texts.js'
import { APP_CALL, type LinkedApproveParams, type LinkedApproveResult, type PermissionPreset } from '@cc/protocol'
import { MANIFEST_FILE } from '../apps/external/manifest.js'
import * as kit from '../apps/external/test-helpers.js'
import { qualify } from '../links/machine-ids.js'
import { SessionAppsHub, type AppSessionKey } from './session-apps.js'
import { FIXTURE_APP, attachWorld, type AttachWorld } from './session-apps.test-helpers.js'

/**
 * Which session receives which app (M4 A-5, decision 4) — verified against a real runtime and
 * real app processes.
 *
 *   a project's session    that project's apps, only if the project is trusted
 *   assistant           only the user-folder apps
 *   an unattached app      an invalid manifest, an untrusted project, an app halted after repeated failures
 *
 * And when that set changes (an app comes or goes, trust flips, the tool list changes), the
 * attached side hears about it.
 */

let w: AttachWorld
let hub: SessionAppsHub

const worker = (projectId: string | null, id = 'w1'): AppSessionKey => ({ id, kind: 'worker', projectId })
const ORCH: AppSessionKey = { id: 'o1', kind: 'orchestrator', projectId: null }
const servers = (key: AppSessionKey) => hub.attach(key).current().map((a) => a.server)

beforeEach(() => {
  w = attachWorld(kit, { maxFailures: 1 })
  w.plant('p1', 'notes')
  w.plant('p1', 'tasks')
  w.plant('p2', 'other')
  w.plant('user', 'helper')
  w.rt.refresh()
  // So an unmatched call (B-1) is not waited on for long — the production value is 5 seconds
  hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 300 })
})

afterEach(async () => {
  hub.dispose()
  await w.dispose()
})

describe('decision 4 — which apps attach', () => {
  it('a project session receives only its own trusted project\'s apps, and the Assistant receives only user-folder apps', () => {
    expect(servers(worker('p1'))).toEqual(['app-notes', 'app-tasks'])
    // A coordinating session is a project session too — the split is by project, not by kind
    expect(servers({ id: 'c1', kind: 'coordinator', projectId: 'p1' })).toEqual(['app-notes', 'app-tasks'])
    // An untrusted project's apps do not attach to that project's sessions either
    expect(servers(worker('p2'))).toEqual([])
    // User-folder apps go only to the Assistant — a project's apps never go to the Assistant
    expect(servers(ORCH)).toEqual(['app-helper'])
    // A session with no project (and that is not the Assistant) receives nothing
    expect(servers(worker(null))).toEqual([])
  })

  it('an invalid manifest and an app halted after repeated failures do not attach, and come back once restarted', async () => {
    w.plant('p1', 'broken', ['--mode', 'crash-on-start'])
    writeFileSync(join(w.roots.p1, '.centralu', 'apps', 'tasks', MANIFEST_FILE), '{ not json')
    w.rt.refresh()
    const a = hub.attach(worker('p1'))
    expect(a.current().map((x) => x.server)).toEqual(['app-broken', 'app-notes'])

    // The fixture dies the moment it starts up — maxFailures is 1, so it halts after just one
    await w.rt.tools({ projectId: 'p1', appId: 'broken' }).catch(() => {})
    await kit.until(() => a.current().map((x) => x.server).join(), (n) => n === 'app-notes')

    await w.rt.restart({ projectId: 'p1', appId: 'broken' })
    await kit.until(() => a.current().map((x) => x.server).join(), (n) => n === 'app-broken,app-notes')
  })

  it('an imported app does not attach to the Assistant before the person turns it on, calling it by name is refused, and turning it on attaches it (M4 E-3)', async () => {
    const source = kit.plantApp(join(w.root, 'src'), 'imp', { server: { command: process.execPath, args: [FIXTURE_APP, '--mode', 'attach'] } })
    const { token, review } = await w.rt.prepareImport(source)
    w.rt.commitImport(token, { enable: false })
    const a = hub.attach(ORCH)
    expect(a.current().map((x) => x.server)).toEqual(['app-helper'])
    // Even holding the old name, as a Codex thread would — the runtime blocks it again on every call
    const refused = await w.rt.call({ projectId: null, appId: 'imp' }, 'peek', {}, { kind: 'session', sessionId: 'o1' })
    expect(refused).toMatchObject({ status: 'rejected', error: expect.stringContaining('not enabled yet') })

    w.rt.enableApp({ projectId: null, appId: 'imp' }, review.reviewKey)
    await kit.until(() => a.current().map((x) => x.server).join(), (n) => n === 'app-helper,app-imp')
  })
})

describe('whether a session can reach an app, and why not (#308, apps.reach)', () => {
  const notes = { projectId: 'p1', appId: 'notes' }

  it('a session reaches the apps decision 4 gives it, and is told an app it is never given belongs elsewhere', () => {
    expect(hub.reach(worker('p1'), notes)).toEqual({ reachable: true })
    expect(hub.reach(ORCH, { projectId: null, appId: 'helper' })).toEqual({ reachable: true })
    // A building session reaches its own user-folder app, which decision 4 alone would not give it
    expect(hub.reach({ ...worker(null), builderOf: { projectId: null, appId: 'helper' } }, { projectId: null, appId: 'helper' })).toEqual({ reachable: true })

    const elsewhere = { reachable: false, reason: 'other-project' }
    expect(hub.reach(worker('p1'), { projectId: 'p2', appId: 'other' })).toEqual(elsewhere)
    expect(hub.reach(ORCH, notes)).toEqual(elsewhere)
    expect(hub.reach(worker(null), { projectId: null, appId: 'helper' })).toEqual(elsewhere)
    // A session that gets no apps at all (one an app stood up)
    expect(hub.reach(null, notes)).toEqual(elsewhere)
    expect(hub.reach(worker('p1'), { projectId: 'p1', appId: 'gone' })).toEqual({ reachable: false, reason: 'unavailable' })
  })

  it('an app the session would be given says what stops it: the project\'s trust, then the app\'s own state', () => {
    // p2 is untrusted: its own session is told so, not that the app belongs elsewhere
    expect(hub.reach(worker('p2'), { projectId: 'p2', appId: 'other' })).toEqual({ reachable: false, reason: 'untrusted' })
    writeFileSync(join(w.roots.p1, '.centralu', 'apps', 'tasks', MANIFEST_FILE), '{ not json')
    w.rt.refresh()
    expect(hub.reach(worker('p1'), { projectId: 'p1', appId: 'tasks' })).toEqual({ reachable: false, reason: 'app-unusable', status: 'invalid' })
  })
})

/**
 * The session's apps are counted again at each read (#2231): the `app` tool lists and calls what the session has at that
 * moment, so nothing is announced to an adapter, and an app that comes or goes mid-session is there, or gone, at once.
 */
describe("the session's apps as they come and go", () => {
  it('current() follows an app folder appearing and disappearing', async () => {
    const a = hub.attach(worker('p1'))
    w.plant('p1', 'fresh')
    w.rt.refresh()
    await kit.until(() => a.current().map((x) => x.server), (s) => s.includes('app-fresh'))
    rmSync(join(w.roots.p1, '.centralu', 'apps', 'fresh'), { recursive: true, force: true })
    w.rt.refresh()
    await kit.until(() => a.current().map((x) => x.server), (s) => !s.includes('app-fresh'))
    expect(await a.call('app-fresh', 'peek', {})).toMatchObject({ isError: true })
  })

  it('an app made after the session started is callable on its next call, with nothing restarted', async () => {
    const a = hub.attach(worker('p1'))
    expect(await a.call('app-made', 'peek', {})).toMatchObject({ isError: true })
    w.plant('p1', 'made')
    w.rt.refresh()
    expect(await a.call('app-made', 'peek', {})).toMatchObject({ isError: false })
  })

  it('flipping trust off takes every app away, and flipping it back on gives them back', async () => {
    const a = hub.attach(worker('p1'))
    w.trust.p1 = false
    w.rt.refresh()
    expect(a.current()).toEqual([])
    w.trust.p1 = true
    w.rt.refresh()
    expect(a.current().map((x) => x.server)).toEqual(['app-notes', 'app-tasks'])
  })
})

describe('the tool list', () => {
  it('is unknown at first (null), and reads only the agent tools by spinning up the app the first time it is needed — descriptions and annotations pass through unchanged', async () => {
    const a = hub.attach(worker('p1'))
    expect(a.current().find((x) => x.server === 'app-notes')?.tools).toBeNull()
    // Attaching alone does not spin up the app (performance budget: zero app processes while nothing is happening)
    expect(w.records('notes').filter((r) => r.t === 'start')).toEqual([])

    const tools = await a.tools('app-notes')
    const names = tools.map((t) => t.name).sort()
    // app_only is UI-only — it never appears in the agent's list. run_status is a tool the host added
    expect(names).toEqual(['echo', 'hold', 'peek', 'poke', 'run_status'])
    expect(tools.find((t) => t.name === 'peek')).toMatchObject({
      title: 'Peek',
      description: 'Reads the value without changing anything',
      annotations: { readOnlyHint: true, openWorldHint: false },
    })
    expect(tools.find((t) => t.name === 'poke')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { to: { type: 'number', description: 'the new value' } },
    })

    // The list read is remembered — even after the app goes down, the next session knows the list without spinning the app up
    await w.rt.restart({ projectId: 'p1', appId: 'notes' })
    const b = hub.attach(worker('p1', 'w2'))
    expect(b.current().find((x) => x.server === 'app-notes')?.tools?.map((t) => t.name).sort()).toEqual(names)
    expect(w.records('notes').filter((r) => r.t === 'start')).toHaveLength(1)
  })

  it('lists the new tools once the app comes back up with them', async () => {
    const extra = join(w.root, 'extra.json')
    w.plant('p1', 'grows', ['--mode', 'attach', '--extra-from', extra])
    w.rt.refresh()
    const a = hub.attach(worker('p1'))
    await a.tools('app-grows')

    writeFileSync(extra, JSON.stringify(['added_later']))
    await w.rt.restart({ projectId: 'p1', appId: 'grows' })
    await a.tools('app-grows') // returns the remembered list — spinning the app up happens on the next need
    await w.rt.tools({ projectId: 'p1', appId: 'grows' }, 'model')
    expect(a.current().find((x) => x.server === 'app-grows')?.tools?.map((t) => t.name)).toContain('added_later')
  })
})

describe('calling', () => {
  it('a session\'s call reaches the runtime, and is recorded, with the caller set to that session', async () => {
    const a = hub.attach(worker('p1', 'sess-rec'))
    const out = await a.call('app-notes', 'poke', { to: 3 })
    expect(out).toMatchObject({ isError: false, content: [{ type: 'text', text: 'poked 3' }] })

    const runs = w.rt.runs({ projectId: 'p1', appId: 'notes' })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ tool: 'poke', callerKind: 'session', callerSessionId: 'sess-rec', status: 'ok' })
  })

  it('answers each session its own early-returned run when two hold the same run id, as two of a linked host may (#1938)', async () => {
    const done = (text: string) => ({ runId: 'run_same', status: 'ok' as const, result: { content: [{ type: 'text' as const, text }] }, error: null, durationMs: 5 })
    hub.remember('run_same', { sessionId: 'w1', server: 'app-tasks', startedAt: Date.now(), outcome: done('first') })
    hub.remember('run_same', { sessionId: 'w2', server: 'app-tasks', startedAt: Date.now(), outcome: done('second') })
    const asked = (id: string) => hub.attach(worker('p1', id)).call('app-tasks', 'run_status', { run_id: 'run_same' })
    expect(await asked('w1')).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('has finished') }, { text: 'first' }] })
    expect(await asked('w2')).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('has finished') }, { text: 'second' }] })
  })

  it('an unattached app cannot be called even by its known name — it never reaches the runtime', async () => {
    const a = hub.attach(worker('p1'))
    // another project's app, a user-folder app
    for (const server of ['app-other', 'app-helper']) {
      const out = await a.call(server, 'echo', { text: 'x' })
      expect(out.isError).toBe(true)
      expect(JSON.stringify(out.content)).toContain('This session has no app named')
    }
    expect(w.rt.runs({ projectId: 'p2', appId: 'other' })).toEqual([])
    expect(w.rt.runs({ projectId: null, appId: 'helper' })).toEqual([])
  })


  it('a call after trust is lost is blocked — checked again on every call, not only when it attached', async () => {
    const a = hub.attach(worker('p1'))
    w.trust.p1 = false
    w.rt.refresh()
    const out = await a.call('app-notes', 'echo', { text: 'x' })
    expect(out.isError).toBe(true)
    expect(w.rt.runs({ projectId: 'p1', appId: 'notes' })).toEqual([])
  })
})

/**
 * Joining a call to its conversation card (M4 B-1). The in-conversation UI stands beneath that
 * call's card — the attachment decides which card that is. If the adapter gives an id, that is
 * it; otherwise it is joined by the call start the adapter saw (`noteCall`) and by matching
 * (server, tool, args), in the order they arrived. The two notifications come by different paths
 * (Codex's stdout, the bridge's WebSocket), so it must work whichever one arrives first.
 */
describe('joining a call to its card id (B-1)', () => {
  const heard = () => {
    const calls: { tool: string; callId: Promise<string | null> }[] = []
    hub.onCall((c) => calls.push({ tool: c.tool, callId: c.callId }))
    return calls
  }

  it('the id the adapter gave is the card', async () => {
    const calls = heard()
    const a = hub.attach(worker('p1'))
    await a.call('app-notes', 'poke', { to: 1 }, { callId: 'toolu_1' })
    expect(await calls[0]!.callId).toBe('toolu_1')
  })

  it('joins to the call start the adapter saw first — ignoring key order and whether args are a string or an object', async () => {
    const calls = heard()
    const a = hub.attach(worker('p1'))
    a.noteCall('item-1', 'app-notes', 'poke', '{"to":2,"x":{"b":1,"a":2}}')
    a.noteCall('item-2', 'app-notes', 'poke', { to: 3 })
    await a.call('app-notes', 'poke', { to: 3 })
    await a.call('app-notes', 'poke', { x: { a: 2, b: 1 }, to: 2 })
    expect(await Promise.all(calls.map((c) => c.callId))).toEqual(['item-2', 'item-1'])
  })

  it('joins to a call start that arrives afterward, even if the call arrives first', async () => {
    const calls = heard()
    const a = hub.attach(worker('p1'))
    const p = a.call('app-notes', 'poke', { to: 4 })
    await kit.until(() => calls.length, (n) => n === 1)
    a.noteCall('item-4', 'app-notes', 'poke', { to: 4 })
    await p
    expect(await calls[0]!.callId).toBe('item-4')
  })

  it('a finished card (a call refused at approval) is excluded from joining — a retry with the same args does not attach to the old card', async () => {
    const calls = heard()
    const a = hub.attach(worker('p1'))
    a.noteCall('denied', 'app-notes', 'poke', { to: 5 })
    a.callEnded('denied')
    a.noteCall('retry', 'app-notes', 'poke', { to: 5 })
    await a.call('app-notes', 'poke', { to: 5 })
    expect(await calls[0]!.callId).toBe('retry')
  })

  it('is null if a match never arrives — the call still finishes normally', async () => {
    hub.dispose()
    hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 100 })
    const calls = heard()
    const a = hub.attach(worker('p1'))
    // A start with a different tool or different args is not a match for this call
    a.noteCall('item-x', 'app-notes', 'peek', {})
    a.noteCall('item-y', 'app-notes', 'poke', { to: 99 })
    const out = await a.call('app-notes', 'poke', { to: 6 })
    expect(out.isError).toBe(false)
    expect(await calls[0]!.callId).toBeNull()
  })
})

/**
 * The person's say on an app call (#2231, decision 5): decided by the host at the call, with its arguments, the same on every
 * CLI. A read never asks; otherwise every preset but `auto` asks, whatever the person's own CLI settings (owner 12-06).
 */
describe("the person's say on an app call, at the call (#2231)", () => {
  type Asked = { sessionId: string; raw: string; about: string | undefined; signal: AbortSignal }
  let asked: Asked[]
  let answer: 'allow' | 'always' | 'deny' | 'wait'
  let preset: PermissionPreset

  beforeEach(() => {
    asked = []
    answer = 'allow'
    preset = 'ask'
    hub.dispose()
    hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      toolListWaitMs: 10_000,
      callJoinWaitMs: 100,
      approval: {
        preset: () => preset,
        ask: (sessionId, detail, signal) => {
          asked.push({ sessionId, raw: detail.raw, about: detail.about, signal })
          if (answer !== 'wait') return Promise.resolve(answer)
          return new Promise((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }))
        },
      },
    })
  })

  const ran = () => w.rt.runs({ projectId: 'p1', appId: 'notes' }).map((r) => r.tool)

  const matrix: [PermissionPreset, boolean][] = [
    ['ask', true],
    ['auto', false],
  ]
  for (const [p, asks] of matrix) {
    it(`${p}: a read never asks, and a write ${asks ? 'asks with its arguments' : 'runs unasked'}`, async () => {
      preset = p
      const a = hub.attach(worker('p1', 'sess-matrix'))
      expect(await a.call('app-notes', 'peek', {})).toMatchObject({ isError: false })
      expect(await a.call('app-notes', 'poke', { to: 2 })).toMatchObject({ isError: false })
      expect(asked.map((x) => [x.sessionId, x.raw])).toEqual(asks ? [['sess-matrix', 'notes: poke {"to":2}']] : [])
      expect(ran()).toEqual(['poke', 'peek'])
    })
  }

  // Owner 12-06 review: a call no session made itself, made for one, is decided by that session's preset on the one call path
  it("an inline view's call in a session is decided by that session's preset; a screen the person opened runs unasked", async () => {
    const notes = { projectId: 'p1', appId: 'notes' }
    for (const p of ['ask', 'auto'] as const) {
      preset = p
      asked = []
      expect(await w.rt.call(notes, 'app_only', {}, { kind: 'view', sessionId: 'sess-view' })).toMatchObject({ status: 'ok' })
      expect(asked.map((x) => [x.sessionId, x.raw.endsWith('app_only {}')]), p).toEqual(p === 'ask' ? [['sess-view', true]] : [])
    }
    preset = 'ask'
    asked = []
    expect(await w.rt.call(notes, 'app_only', {}, { kind: 'view' })).toMatchObject({ status: 'ok' })
    expect(asked).toEqual([])
    answer = 'deny'
    expect(await w.rt.call(notes, 'app_only', {}, { kind: 'view', sessionId: 'sess-view' })).toMatchObject({ status: 'rejected', error: 'The person denied this call. Nothing ran.' })
  })

  it("a call an app makes in a chain a session started is decided by that session's preset", async () => {
    const notes = { projectId: 'p1', appId: 'notes' }
    let parent = ''
    const holding = w.rt.call(notes, 'hold', {}, { kind: 'session', sessionId: 'sess-chain' }, { onRun: (id) => (parent = id) })
    // The app has the call: its run is open for a call it makes in turn
    await kit.until(() => w.records('notes'), (recs) => recs.some((r) => (r as { t?: string }).t === 'holding'))
    answer = 'deny'
    expect(await w.rt.call(notes, 'poke', { to: 9 }, { kind: 'app', parentRunId: parent })).toMatchObject({ status: 'rejected', error: 'The person denied this call. Nothing ran.' })
    expect(asked.map((x) => [x.sessionId, x.raw.endsWith('poke {"to":9}')])).toEqual([['sess-chain', true]])
    writeFileSync(w.gate('notes'), '')
    await holding
  })

  // Owner 12-06 (review D2): a chain under a linked host's session is decided by that session's own host, as one of its own sessions' calls
  it("a chain a linked host's session started is asked of that session's own host, never run unasked here; one that does not know the ask refuses it", async () => {
    const notes = { projectId: 'p1', appId: 'notes' }
    let parent = ''
    preset = 'ask'
    const asks: LinkedApproveParams[] = []
    let reply = (): Promise<LinkedApproveResult> => Promise.resolve({ refused: 'The person denied this call. Nothing ran.' })
    hub.useLinkedApprovals((peer, p) => (asks.push(p), peer === 'hub' ? reply() : null))
    const holding = w.rt.call(notes, 'hold', {}, { kind: 'session', sessionId: qualify('hub', 'sess-far') }, { onRun: (id) => (parent = id) })
    await kit.until(() => w.records('notes'), (recs) => recs.some((r) => (r as { t?: string }).t === 'holding'))
    const hop = () => w.rt.call(notes, 'poke', { to: 9 }, { kind: 'app', parentRunId: parent })
    expect(await hop()).toMatchObject({ status: 'rejected', error: 'The person denied this call. Nothing ran.' })
    expect(asks).toEqual([expect.objectContaining({ session: 'sess-far', tool: 'poke', args: { to: 9 }, unasked: false })])
    expect(asked).toEqual([])
    reply = () => Promise.reject(new Error('Unknown method: hub.approveAppCall. This Centralu host does not have it; the window may be from another build.'))
    expect(await hop()).toMatchObject({ status: 'rejected', error: "That computer's Centralu cannot ask about it; update it. Nothing ran." })
    reply = () => Promise.resolve({ refused: null })
    expect(await hop()).toMatchObject({ status: 'ok' })
    writeFileSync(w.gate('notes'), '')
    await holding
  })

  it('the card is marked as an app call (no "always" in a window), and an "always" from an older window runs this call only: nothing is remembered', async () => {
    answer = 'always'
    const a = hub.attach(worker('p1'))
    expect(await a.call('app-notes', 'poke', { to: 6 })).toMatchObject({ isError: false })
    expect(await a.call('app-notes', 'poke', { to: 7 })).toMatchObject({ isError: false })
    expect(asked.map((x) => [x.about, x.raw])).toEqual([
      [APP_CALL, 'notes: poke {"to":6}'],
      [APP_CALL, 'notes: poke {"to":7}'],
    ])
    expect(ran()).toEqual(['poke', 'poke'])
  })

  it("the person's Deny runs nothing and says so", async () => {
    answer = 'deny'
    const a = hub.attach(worker('p1'))
    const out = await a.call('app-notes', 'poke', { to: 3 })
    expect(out).toMatchObject({ isError: true, content: [{ type: 'text', text: 'The person denied this call. Nothing ran.' }] })
    expect(ran()).toEqual([])
  })

  it('arguments its schema refuses are answered with the schema, before any card, and nothing runs; so is an unknown tool', async () => {
    const a = hub.attach(worker('p1'))
    const wrong = await a.call('app-notes', 'poke', { to: 'seven' })
    expect(wrong.isError).toBe(true)
    expect(JSON.stringify(wrong.content)).toContain('Wrong arguments for poke: to: ')
    expect(JSON.stringify(wrong.content)).toContain('the new value')
    const missing = await a.call('app-notes', 'nope', {})
    expect(JSON.stringify(missing.content)).toContain('notes has no tool \\"nope\\". Nothing ran.')
    expect(asked).toEqual([])
    // The unknown tool reached the runtime, which refused it and kept the row: the app's runs show what the agent tried
    expect(w.rt.runs({ projectId: 'p1', appId: 'notes' }).map((r) => `${r.tool} ${r.status}`)).toEqual(['nope rejected'])
  })

  it("a tool the caller's list did not hold never runs, even one the runtime would run (a stale list): refused and recorded", async () => {
    const out = await w.rt.call({ projectId: 'p1', appId: 'notes' }, 'poke', { to: 4 }, { kind: 'session', sessionId: 'claude-s1' }, { notListed: true })
    expect(out).toMatchObject({ status: 'rejected', error: "poke was not in the caller's tool list when it called" })
    expect(w.rt.runs({ projectId: 'p1', appId: 'notes' }).map((r) => `${r.tool} ${r.status}`)).toEqual(['poke rejected'])
  })

  it('a card the person has not answered within the bridge bound is withdrawn, and nothing runs', async () => {
    answer = 'wait'
    const a = hub.attach(worker('p1'))
    const out = await a.call('app-notes', 'poke', { to: 4 }, { waitMs: 1_000 })
    expect(JSON.stringify(out.content)).toContain('did not answer the card for this call within 1 s, so it was withdrawn')
    expect(asked[0]!.signal.aborted).toBe(true)
    expect(ran()).toEqual([])
  })

  it('stopping the session while its card stands withdraws the card and refuses the call', async () => {
    answer = 'wait'
    const a = hub.attach(worker('p1'))
    const p = a.call('app-notes', 'poke', { to: 5 })
    await kit.until(() => asked.length, (n) => n === 1)
    a.cancelAll()
    expect(await p).toMatchObject({ isError: true, content: [{ type: 'text', text: 'The card for this call was withdrawn. Nothing ran.' }] })
    expect(asked[0]!.signal.aborted).toBe(true)
    expect(ran()).toEqual([])
  })

  it('an app the session does not have is refused before any card, whatever the preset', async () => {
    preset = 'auto'
    const a = hub.attach(worker('p1'))
    expect(await a.call('app-other', 'peek', {})).toMatchObject({ isError: true })
    expect(w.rt.runs({ projectId: 'p2', appId: 'other' })).toEqual([])
  })
})
