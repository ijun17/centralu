import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CALLER_TOOLS } from './broker.js'
import { Miniapps, resultText, type MiniappCaller, type MiniappRef, type BrokerHost } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, fakeBrokerHost, plantMiniapp, until } from '../runtime/test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const FIXTURE = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let fixture = ''
let dataRoot = ''
let projRoot = ''
let miniappLogs = ''
let changed: MiniappRef[] = []
let causes: (MiniappCaller | null)[] = []
let rt: Miniapps

type Rec = { t: string; pid: number; runId?: string | null; mode?: string; text?: string; method?: string }
const records = (id: string): Rec[] => {
  const f = join(miniappLogs, `${id}.jsonl`)
  if (!existsSync(f)) return []
  return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Rec)
}

const plant = (id: string, over: Record<string, unknown> = {}) =>
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), id, {
    server: { command: process.execPath, args: [FIXTURE, '--log', join(miniappLogs, `${id}.jsonl`), '--mode', 'mediation'] },
    ...over,
  })
const ref = (appId: string): MiniappRef => ({ projectId: 'p1', appId })
const openRunOf = (appId: string) =>
  until(
    () => [...(rt as unknown as { calls: { openRuns: Map<string, { entry: { ref: MiniappRef } }> } }).calls.openRuns].find(([, r]) => r.entry.ref.appId === appId)?.[0],
    (id) => id !== undefined,
  ) as Promise<string>
const VIEW: MiniappCaller = { kind: 'view' }
const SESSION: MiniappCaller = { kind: 'session', sessionId: 's1' }

const make = (host?: BrokerHost) => {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
    emitChanged: (r, cause) => {
      changed.push(r)
      causes.push(cause ?? null)
    },
  })
  rt.refresh()
  if (host) rt.attachBrokerHost(host)
  return rt
}

beforeEach(() => {
  fixture = tempRoot('cc-apps-med-')
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  miniappLogs = join(fixture, 'fixture-logs')
  for (const d of [dataRoot, projRoot, miniappLogs]) mkdirSync(d)
  changed = []
  causes = []
  plant('notes')
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(fixture)
})

describe('audience — both directions', () => {
  it('the agent-facing list carries only model tools, and the screen-facing one only app tools', async () => {
    make()
    const names = async (a?: 'model' | 'app') => (await rt.tools(ref('notes'), a)).map((t) => t.name).sort()
    expect(await names('model')).toEqual(['ask_broker', 'ask_broker_read', 'crash', 'echo', 'fail', 'model_only', 'slow', 'whoami'])
    expect(await names('app')).toEqual(['app_only', 'ask_broker', 'ask_broker_read', 'crash', 'echo', 'fail', 'slow', 'whoami'])
  })

  it('a screen cannot call a model-only tool, and a session cannot call an app-only tool — the call never even reaches the app', async () => {
    make()
    const viewToModel = await rt.call(ref('notes'), 'model_only', {}, VIEW)
    expect(viewToModel).toMatchObject({ status: 'rejected', result: null })
    expect(viewToModel.error).toContain('visibility')
    const sessionToApp = await rt.call(ref('notes'), 'app_only', {}, SESSION)
    expect(sessionToApp.status).toBe('rejected')

    expect((await rt.call(ref('notes'), 'app_only', {}, VIEW)).status).toBe('ok')
    expect((await rt.call(ref('notes'), 'model_only', {}, SESSION)).status).toBe('ok')
    expect((await rt.call(ref('notes'), 'echo', { text: 'hi' }, VIEW)).status).toBe('ok')
    expect((await rt.call(ref('notes'), 'echo', { text: 'hi' }, SESSION)).status).toBe('ok')
  })

  it('a malformed audience field is never read as the default — the tool is dropped instead, so the malformed side stays closed', async () => {
    make()
    const out = await rt.call(ref('notes'), 'bad_visibility', {}, VIEW)
    expect(out).toMatchObject({ status: 'rejected' })
    expect(out.error).toContain('This mini app has no tool named')
    expect(rt.list()[0]!.warnings.join('\n')).toContain('bad_visibility')
  })
})

describe('run id', () => {
  it('a new run id is issued on every call and sent to the app in tools/call\'s _meta', async () => {
    make()
    const a = await rt.call(ref('notes'), 'whoami', {}, VIEW)
    const b = await rt.call(ref('notes'), 'whoami', {}, VIEW)
    expect(resultText(a.result!)).toBe(a.runId)
    expect(resultText(b.result!)).toBe(b.runId)
    expect(a.runId).not.toBe(b.runId)
  })
})

describe('outcomes and the "changed" notification', () => {
  it('a call that reached the app announces once every time it ends, and a denial never announces', async () => {
    make()
    await rt.call(ref('notes'), 'echo', { text: 'x' }, VIEW)
    expect(changed).toEqual([ref('notes')])
    await rt.call(ref('notes'), 'model_only', {}, VIEW)
    expect(changed).toHaveLength(1)
    const failed = await rt.call(ref('notes'), 'fail', {}, VIEW)
    expect(failed).toMatchObject({ status: 'error', error: 'the thing failed' })
    expect(changed).toHaveLength(2)
  })

  it('a read-only tool (readOnlyHint: true) never announces, and a tool with no annotation announces attributed to whoever called it', async () => {
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'board', { server: { command: process.execPath, args: [FIXTURE, '--mode', 'attach'] } })
    make()
    const board = ref('board')
    const frame: MiniappCaller = { kind: 'view', instanceId: 'frame-1' }
    expect((await rt.call(board, 'peek', {}, frame)).status).toBe('ok')
    expect((await rt.call(board, 'peek', {}, SESSION)).status).toBe('ok')
    expect(changed).toEqual([])
    expect((await rt.call(board, 'poke', { to: 1 }, frame)).status).toBe('ok')
    expect((await rt.call(board, 'poke', { to: 2 }, SESSION)).status).toBe('ok')
    expect(changed).toEqual([board, board])
    expect(causes).toEqual([frame, SESSION])
  })

  it('a call that ended before it was ever sent to the app (cancelled while starting) never announces — nothing changed', async () => {
    make()
    const ac = new AbortController()
    const p = rt.call(ref('notes'), 'slow', {}, SESSION, { signal: ac.signal })
    ac.abort()
    expect((await p).status).toBe('cancelled')
    expect(changed).toEqual([])
  })

  it('if the app dies mid-call, it ends as error, and that death is counted as a crash', async () => {
    make()
    const out = await rt.call(ref('notes'), 'crash', {}, SESSION)
    expect(out.status).toBe('error')
    await until(() => rt.list()[0]!.status, (s) => s === 'crashed')
    expect(rt.list()[0]!.error).toContain('fixture: dying mid-call')
  })
})

describe('cancellation', () => {
  it('when the caller cancels, the run ends as cancelled and the app receives notifications/cancelled', async () => {
    make()
    const ac = new AbortController()
    const p = rt.call(ref('notes'), 'slow', {}, SESSION, { signal: ac.signal })
    await until(() => records('notes').some((r) => r.t === 'method' && r.method === 'tools/call'), (x) => x)
    ac.abort()
    const out = await p
    expect(out.status).toBe('cancelled')
    await until(() => records('notes').find((r) => r.t === 'aborted'), (r) => r !== undefined)
    expect(records('notes').find((r) => r.t === 'aborted')!.runId).toBe(out.runId)
  })

  it('a call made by another app (caller=app) is cancelled together when its parent run is cancelled', async () => {
    plant('other')
    make()
    const parentAc = new AbortController()
    const parent = rt.call(ref('notes'), 'slow', {}, SESSION, { signal: parentAc.signal })
    const parentId = await openRunOf('notes')
    const child = rt.call(ref('other'), 'slow', {}, { kind: 'app', parentRunId: parentId })
    await until(() => records('other').some((r) => r.t === 'method' && r.method === 'tools/call'), (x) => x)
    parentAc.abort()
    expect((await parent).status).toBe('cancelled')
    expect((await child).status).toBe('cancelled')
  })

  it('an app call presenting a parent that is not open is refused', async () => {
    make()
    const out = await rt.call(ref('notes'), 'echo', { text: 'x' }, { kind: 'app', parentRunId: 'run_nope' })
    expect(out).toMatchObject({ status: 'rejected' })
    expect(out.error).toContain('The run that asked for this call is not open')
  })
})

describe('the broker server (fd 3)', () => {
  const brokerAnswer = async (appId: string, args: Record<string, unknown>) => {
    const out = await rt.call(ref(appId), 'ask_broker', args, SESSION)
    expect(out.status).toBe('ok')
    return resultText(out.result!)
  }

  it('accepts a broker call carrying its own run id — a request never declared is refused by the desk with a reason', async () => {
    make()
    const text = await brokerAnswer('notes', { mode: 'run' })
    expect(text).toBe('broker isError=true: run_agent refused: this mini app did not declare "uses": { "agent": … } in its manifest — a mini app may run an agent only if its manifest says so')
    expect(await brokerAnswer('notes', { mode: 'run', tool: 'call_app' })).toContain('call_app refused: "other" is not in this mini app\'s "uses.miniapps"')
    expect(await brokerAnswer('notes', { mode: 'run', tool: 'host_data' })).toContain('host_data refused: "sessions.list" is not in this mini app\'s "uses.host"')
  })

  it('what borrows the rights of its caller is refused with no run id (an app waking itself up on its own)', async () => {
    make()
    for (const tool of CALLER_TOOLS)
      expect(await brokerAnswer('notes', { mode: 'none', tool })).toContain(`rejected: ${tool} acts for the one who called this mini app, so it must carry the run id of the call being handled`)
  })

  it('a made-up id, a finished run\'s id, and another app\'s live id are all refused', async () => {
    plant('other')
    make()
    expect(await brokerAnswer('notes', { mode: 'given', runId: 'run_deadbeef' })).toContain('rejected: run_deadbeef is not an open run of this mini app')

    const finished = await rt.call(ref('notes'), 'whoami', {}, VIEW)
    expect(await brokerAnswer('notes', { mode: 'given', runId: finished.runId })).toContain(`rejected: ${finished.runId} is not an open run`)

    const ac = new AbortController()
    const live = rt.call(ref('other'), 'slow', {}, SESSION, { signal: ac.signal })
    const liveId = await openRunOf('other')
    expect(await brokerAnswer('notes', { mode: 'given', runId: liveId })).toContain(`rejected: ${liveId} is not an open run of this mini app`)
    ac.abort()
    await live
    expect(readFileSync(join(dataRoot, 'app-logs', 'p1', 'notes.log'), 'utf8')).toContain('broker rejected run_agent')
  })

  it('when the parent run is cancelled, the broker work beneath it is cancelled too — even if the app never forwards the signal', async () => {
    rmSync(join(projRoot, ...PROJECT_MINIAPPS, 'notes'), { recursive: true })
    plant('notes', { uses: { apps: ['other'] } })
    plant('other')
    make(fakeBrokerHost())
    const ac = new AbortController()
    const p = rt.call(ref('notes'), 'ask_broker', { mode: 'run-nosignal', tool: 'call_app', args: { app: 'other', tool: 'slow' } }, SESSION, { signal: ac.signal })
    await openRunOf('other')
    ac.abort()
    expect((await p).status).toBe('cancelled')
    await until(() => records('other').some((r) => r.t === 'aborted'), (x) => x)
  })
})

describe('when a run ends, the broker work beneath it also ends', () => {
  it('even if the app answers its own call without waiting on the broker call, that broker work is cancelled the moment the run closes', async () => {
    rmSync(join(projRoot, ...PROJECT_MINIAPPS, 'notes'), { recursive: true })
    plant('notes', { uses: { apps: ['other'] } })
    plant('other')
    make(fakeBrokerHost())
    expect((await rt.call(ref('other'), 'echo', { text: 'up' }, SESSION)).status).toBe('ok')
    const out = rt.call(ref('notes'), 'ask_broker', { mode: 'run-detached', tool: 'call_app', args: { app: 'other', tool: 'slow' } }, SESSION)
    await openRunOf('other')
    expect((await out).status).toBe('ok')
    await until(() => records('other').some((r) => r.t === 'aborted'), (x) => x)
    expect(records('other').map((r) => r.t)).not.toContain('finished')
  })
})

describe('reading a resource (a screen\'s ui:// document)', () => {
  it('starts the app and returns the resource as-is', async () => {
    make()
    const r = await rt.readResource(ref('notes'), 'ui://fixture/view')
    expect(r.contents[0]).toMatchObject({ uri: 'ui://fixture/view', text: '<p>fixture view</p>' })
  })
})
