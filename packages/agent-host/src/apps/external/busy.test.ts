import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppLifecycle, type LifecycleHost } from './app-lifecycle.js'
import type { AppEntry } from './app-entry.js'
import type { AppProcess } from './app-process.js'
import { ExternalApps, resultText, type AppRef } from './runtime.js'
import { DEFAULT_TIMING } from './runtime-types.js'
import { appTemplateDir } from './discovery.js'
import { scaffoldApp } from './app-template.test-helpers.js'
import { until } from './test-helpers.js'
import { alive } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

let root = ''
let dataRoot = ''
let projRoot = ''
let rt: ExternalApps | null = null

beforeEach(() => {
  off = new Set()
  listed = true
  root = tempRoot('cc-app-busy-')
  dataRoot = join(root, 'data')
  projRoot = join(root, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
})

afterEach(async () => {
  await rt?.dispose()
  rt = null
  await removeTree(root)
})

const IDLE_MS = 200
const RESUME_MS = 50
const ref = (appId: string): AppRef => ({ projectId: 'p1', appId })
const caller = { kind: 'session' as const, sessionId: 's1' }

function plant(id: string, { background = true, atStart = false } = {}): void {
  const dir = join(projRoot, '.centralu', 'apps', id)
  mkdirSync(dirname(dir), { recursive: true })
  scaffoldApp(appTemplateDir(), dir, { id, name: id, description: `${id} app` })
  const manifest = JSON.parse(readFileSync(join(dir, 'centralu.app.json'), 'utf8')) as Record<string, unknown>
  if (background) manifest.uses = { background: 'lands queued pull requests' }
  writeFileSync(join(dir, 'centralu.app.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { McpServer, serveStdio, z, centralu } from './runtime/centralu-app-runtime.mjs'
${atStart ? "void centralu.busy('started busy')" : ''}
serveStdio(() => {
  const server = new McpServer({ name: '${id}', version: '0' }, { capabilities: { tools: {} } })
  const say = (t) => ({ content: [{ type: 'text', text: String(t) }] })
  centralu.tool(server, 'hold', { description: 'Hold', inputSchema: z.object({ reason: z.string() }) }, async ({ reason }) => say(await centralu.busy(reason)))
  centralu.tool(server, 'release', { description: 'Release' }, async () => say(await centralu.busy(false)))
  centralu.tool(server, 'pid', { description: 'Pid' }, async () => say(process.pid))
  // Says it is busy, so a test knows the call arrived, then never answers
  centralu.tool(server, 'stall', { description: 'Stall' }, async () => (await centralu.busy('stalling'), new Promise(() => {})))
  return server
})
`,
  )
}

let off = new Set<string>()
let listed = true

function runtime(): ExternalApps {
  rt = new ExternalApps({
    projects: () => (listed ? [{ id: 'p1', path: projRoot, trusted: true }] : []),
    dataRoot,
    reservedIds: [],
    off: (r) => off.has(r.appId),
    timing: { idleMs: IDLE_MS, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, resumeBusyMs: RESUME_MS },
  })
  rt.refresh()
  return rt
}

async function call(r: ExternalApps, appId: string, tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const out = await r.call(ref(appId), tool, args, caller)
  expect(out.status).toBe('ok')
  return resultText(out.result!)
}

const info = (r: ExternalApps, appId: string) => r.list().find((a) => a.appId === appId)
const pastIdle = () => new Promise((resolve) => setTimeout(resolve, IDLE_MS * 4))

describe('an app busy with background work is not stopped for being idle (#1236)', () => {
  it('holds its process past the idle time while busy, shows why on its row, and stops on idle once it releases', async () => {
    plant('queue')
    const r = runtime()
    const pid = Number(await call(r, 'queue', 'pid'))
    expect(await call(r, 'queue', 'hold', { reason: 'merge queue, 3 items' })).toBe('true')

    await pastIdle()
    expect(alive(pid)).toBe(true)
    expect(info(r, 'queue')).toMatchObject({ status: 'running', busy: 'merge queue, 3 items' })
    expect(info(r, 'queue')?.uses).toEqual({ background: 'lands queued pull requests' })

    expect(await call(r, 'queue', 'release')).toBe('true')
    await until(() => alive(pid), (a) => a === false)
    expect(info(r, 'queue')?.status).toBe('stopped')
    expect(info(r, 'queue')?.busy).toBeUndefined()
  })

  it('counts a hold the app makes while it is still starting, outside any call', async () => {
    plant('early', { atStart: true })
    const r = runtime()
    const pid = Number(await call(r, 'early', 'pid'))
    await pastIdle()
    expect(alive(pid)).toBe(true)
    expect(info(r, 'early')?.busy).toBe('started busy')
  })

  it('refuses a hold from an app that does not declare uses.background: the idle rule stops it as before', async () => {
    plant('undeclared', { background: false })
    const r = runtime()
    const pid = Number(await call(r, 'undeclared', 'pid'))
    expect(await call(r, 'undeclared', 'hold', { reason: 'forever' })).toBe('false')
    await until(() => alive(pid), (a) => a === false)
    expect(info(r, 'undeclared')?.busy).toBeUndefined()
  })

  it('the person stopping the app ends its hold with its process', async () => {
    plant('stoppable')
    const r = runtime()
    const pid = Number(await call(r, 'stoppable', 'pid'))
    await call(r, 'stoppable', 'hold', { reason: 'working' })
    await r.restart(ref('stoppable'))
    await until(() => alive(pid), (a) => a === false)
    expect(info(r, 'stoppable')).toMatchObject({ status: 'stopped' })
    expect(info(r, 'stoppable')?.busy).toBeUndefined()
  })
})

describe('a host that starts again resumes the apps that were busy (#1236)', () => {
  const busyFile = () => join(dataRoot, 'app-busy.json')
  const recorded = () => (existsSync(busyFile()) ? Object.values(JSON.parse(readFileSync(busyFile(), 'utf8')) as Record<string, { appId: string }>).map((r) => r.appId) : [])
  const pastResume = () => new Promise((resolve) => setTimeout(resolve, RESUME_MS + 1_500))

  it('starts an app that held busy when the host stopped, with no call, and it holds again', async () => {
    plant('queue', { atStart: true })
    const first = runtime()
    await call(first, 'queue', 'pid')
    await until(() => info(first, 'queue')?.busy, (b) => b === 'started busy')
    await first.dispose()
    expect(recorded()).toEqual(['queue'])

    const r = runtime()
    expect(info(r, 'queue')?.status).toBe('stopped')
    await until(() => info(r, 'queue'), (a) => a?.status === 'running' && a.busy === 'started busy')
    expect(recorded()).toEqual(['queue'])
  })

  it('does not start one that let its hold go, nor one the person stopped', async () => {
    plant('released')
    plant('stopped')
    const first = runtime()
    await call(first, 'released', 'hold', { reason: 'work' })
    await call(first, 'released', 'release')
    await call(first, 'stopped', 'hold', { reason: 'work' })
    await first.restart(ref('stopped'))
    expect(recorded()).toEqual([])
    await first.dispose()

    const r = runtime()
    await pastResume()
    expect([info(r, 'released')?.status, info(r, 'stopped')?.status]).toEqual(['stopped', 'stopped'])
  })

  it('does not start one the person turned off on this computer meanwhile, and spends its record (#1938)', async () => {
    plant('queue')
    const first = runtime()
    await call(first, 'queue', 'hold', { reason: 'work' })
    await first.dispose()
    expect(recorded()).toEqual(['queue'])
    off.add('queue')

    const r = runtime()
    await pastResume()
    expect(info(r, 'queue')).toMatchObject({ status: 'stopped', off: true })
    expect(recorded()).toEqual([])
  })

  it('does not start one that no longer declares uses.background, and spends its record', async () => {
    plant('queue')
    const first = runtime()
    await call(first, 'queue', 'hold', { reason: 'work' })
    await first.dispose()
    expect(recorded()).toEqual(['queue'])
    const manifest = join(projRoot, '.centralu', 'apps', 'queue', 'centralu.app.json')
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), uses: {} }, null, 2))

    const r = runtime()
    await pastResume()
    expect(info(r, 'queue')?.status).toBe('stopped')
    expect(recorded()).toEqual([])
  })
})

describe('an app turned off on this computer (#1938, docs/plans/remote-hub.md §13.7)', () => {
  it('stops at once though busy, is refused every call and never starts; turned on, it starts when next needed', async () => {
    plant('queue')
    const r = runtime()
    const pid = Number(await call(r, 'queue', 'pid'))
    await call(r, 'queue', 'hold', { reason: 'work' })
    expect(info(r, 'queue')).toMatchObject({ status: 'running', busy: 'work' })
    expect(info(r, 'queue')?.off).toBeUndefined()

    off.add('queue')
    r.appSettingsChanged(ref('queue'))
    await until(() => alive(pid), (a) => !a)
    expect(info(r, 'queue')).toMatchObject({ status: 'stopped', off: true })
    expect(info(r, 'queue')?.busy).toBeUndefined()
    const refused = await r.call(ref('queue'), 'pid', {}, caller)
    expect(refused).toMatchObject({ status: 'rejected', error: "queue is turned off on this computer, so nothing ran. Only the person can turn it on (its project's Settings → Apps)." })
    await pastIdle()
    expect(info(r, 'queue')?.status).toBe('stopped')

    off.delete('queue')
    r.appSettingsChanged(ref('queue'))
    expect(info(r, 'queue')?.status).toBe('stopped')
    expect(info(r, 'queue')?.off).toBeUndefined()
    expect(Number(await call(r, 'queue', 'pid'))).not.toBe(pid)
  })

  it('a call running when it is turned off is told so, and that it may have done part of it', async () => {
    plant('queue')
    const r = runtime()
    const running = r.call(ref('queue'), 'stall', {}, caller)
    await until(() => info(r, 'queue')?.busy, (b) => b === 'stalling')
    off.add('queue')
    r.appSettingsChanged(ref('queue'))
    expect(await running).toMatchObject({
      status: 'error',
      error: 'queue was stopped while this call ran (turned off on this computer), so it may have done part of it.',
    })
  })
})

describe('a hold belongs to the process that made it (#1236)', () => {
  function world(background = true) {
    const recordedHolds: (string | null)[] = []
    const host = {
      timing: { ...DEFAULT_TIMING, idleMs: 60_000 },
      appsChanged: () => {},
      busyRecorded: (_e: AppEntry, reason: string | null) => void recordedHolds.push(reason),
    } as unknown as LifecycleHost
    const lifecycle = new AppLifecycle(host)
    const e = {
      ref: { projectId: 'p1', appId: 'a' },
      manifest: { uses: background ? { background: 'work' } : {} },
      life: { proc: { alive: true } as unknown as AppProcess, pipeId: 2, busy: null, idle: null, inflight: 0 },
    } as unknown as AppEntry
    return { lifecycle, e, recordedHolds }
  }

  it("refuses a report from a process older than the app's current one, and ignores a hold once its process is not current", () => {
    const { lifecycle, e, recordedHolds } = world()
    expect(lifecycle.setBusy(e, 1, 'from the old process')).toMatch(/no longer the app's current one/)
    expect(lifecycle.busyReason(e)).toBe(null)
    expect(recordedHolds).toEqual([])

    expect(lifecycle.setBusy(e, 2, 'now')).toBe(null)
    expect(lifecycle.busyReason(e)).toBe('now')
    expect(lifecycle.setBusy(e, 3, 'starting')).toBe(null)
    expect(lifecycle.busyReason(e)).toBe(null)
    e.life.pipeId = 3
    expect(lifecycle.busyReason(e)).toBe('starting')
    ;(e.life as { proc: unknown }).proc = { alive: false }
    expect(lifecycle.busyReason(e)).toBe(null)
  })

  it('refuses a hold from an app that does not declare uses.background, and records nothing', () => {
    const { lifecycle, e, recordedHolds } = world(false)
    expect(lifecycle.setBusy(e, 2, 'work')).toMatch(/does not declare/)
    expect(lifecycle.busyReason(e)).toBe(null)
    expect(recordedHolds).toEqual([])
  })
})

describe('an app busy in a project let go of for a while starts again after (#2932)', () => {
  const busyFile = () => join(dataRoot, 'app-busy.json')
  const recorded = () => (existsSync(busyFile()) ? Object.values(JSON.parse(readFileSync(busyFile(), 'utf8')) as Record<string, { appId: string }>).map((r) => r.appId) : [])

  it('is stopped while the folder is let go of, and runs and holds again once it is taken back', async () => {
    plant('queue', { atStart: true })
    const r = runtime()
    const pid = Number(await call(r, 'queue', 'pid'))
    await until(() => info(r, 'queue')?.busy, (b) => b === 'started busy')
    const during = await r.releaseProject('p1', async () => [alive(pid), info(r, 'queue')])
    expect(during).toEqual([false, undefined])
    await until(() => info(r, 'queue'), (a) => a?.status === 'running' && a.busy === 'started busy')
    expect(Number(await call(r, 'queue', 'pid'))).not.toBe(pid)
  })

  it('keeps the record of a busy app through a host start that comes while its project is let go of, and starts it once it is taken back', async () => {
    plant('queue', { atStart: true })
    const first = runtime()
    await call(first, 'queue', 'pid')
    await until(() => info(first, 'queue')?.busy, (b) => b === 'started busy')
    await first.dispose()

    const r = runtime()
    await r.releaseProject('p1', () => new Promise((resolve) => setTimeout(resolve, RESUME_MS * 6)))
    await until(() => info(r, 'queue'), (a) => a?.status === 'running' && a.busy === 'started busy')
  })

  it('spends the record of an app whose project went while it was let go of, and starts nothing', async () => {
    plant('queue')
    const r = runtime()
    await call(r, 'queue', 'hold', { reason: 'work' })
    await r.releaseProject('p1', async () => {
      listed = false
    })
    expect([recorded(), r.list().filter((a) => a.projectId === 'p1')]).toEqual([[], []])
  })
})
