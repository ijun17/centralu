import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { onMiniappListChanged } from './miniapp-list-events.js'
import { Miniapps, type RuntimeTiming } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../runtime/test-helpers.js'
import { eventually, quietFor } from '../../../../../tooling/test-timing.js'

const FIXTURE = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let fixture = ''
let dataRoot = ''
let projRoot = ''
let projects: { id: string; path: string; trusted: boolean }[] = []
let rt: Miniapps
let heard: string[] = []

const snapshot = () =>
  rt
    .list()
    .filter((a) => a.projectId === 'p1')
    .map((a) => `${a.appId}:${a.status}`)
    .sort()
    .join(',')

const make = (timing: Partial<RuntimeTiming> = {}) => {
  rt = new Miniapps({
    projects: () => projects,
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, backoffBaseMs: 100, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, maxFailures: 2, ...timing },
  })
  onMiniappListChanged(rt, () => heard.push(snapshot()))
  return rt
}

const heardTimes = async (n: number) => {
  await eventually(() => heard.length >= n)
  await quietFor(30)
}

const plant = (id: string, mode = 'normal', over: Record<string, unknown> = {}) =>
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), id, { server: { command: process.execPath, args: [FIXTURE, '--mode', mode] }, ...over })

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-apps-list-')))
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
  projects = [{ id: 'p1', path: projRoot, trusted: true }]
  heard = []
})

afterEach(async () => {
  await rt?.dispose()
  rmSync(fixture, { recursive: true, force: true })
})

describe('discovery', () => {
  it('broadcasts on each appearance, edit, or disappearance of an app folder, and the list is already in that shape by the time it broadcasts', async () => {
    make().refresh()
    await quietFor(30)
    expect(heard).toEqual([])

    plant('notes')
    rt.refresh()
    await heardTimes(1)
    expect(heard).toEqual(['notes:stopped'])

    plant('notes', 'normal', { name: 'Renamed notes' })
    rt.refresh()
    await heardTimes(2)
    expect(heard).toHaveLength(2)
    expect(rt.list().find((a) => a.appId === 'notes')?.name).toBe('Renamed notes')

    rmSync(join(projRoot, ...PROJECT_MINIAPPS, 'notes'), { recursive: true })
    rt.refresh()
    await heardTimes(3)
    expect(heard).toEqual(['notes:stopped', 'notes:stopped', ''])
  })

  it('a rescan where nothing changed is quiet', async () => {
    plant('notes')
    make().refresh()
    await heardTimes(1)
    const base = heard.length

    rt.refresh()
    rt.refresh()
    await quietFor(30)
    expect(heard.length).toBe(base)
  })
})

describe('trust', () => {
  it('broadcasts when trust is turned off and on, and also broadcasts an app disappearing when its project is removed from the registry', async () => {
    plant('notes')
    make().refresh()
    await heardTimes(1)
    heard = []

    projects = [{ ...projects[0]!, trusted: false }]
    rt.refresh()
    await heardTimes(1)
    expect(heard).toEqual(['notes:untrusted'])

    projects = [{ ...projects[0]!, trusted: true }]
    rt.refresh()
    await heardTimes(2)
    expect(heard).toEqual(['notes:untrusted', 'notes:stopped'])

    projects = []
    rt.refresh()
    await heardTimes(3)
    expect(heard.at(-1)).toBe('')
  })
})

describe("an app's lifecycle", () => {
  it('broadcasts starting → running → shut down for idle, in order', async () => {
    plant('notes')
    make({ idleMs: 200 }).refresh()
    await heardTimes(1)
    heard = []

    await rt.tools({ projectId: 'p1', appId: 'notes' })
    await until(() => heard.at(-1), (h) => h === 'notes:running')
    expect(heard).toEqual(['notes:starting', 'notes:running'])

    await until(() => heard.at(-1), (h) => h === 'notes:stopped', 3000)
  })

  it('broadcasts crashed with a reason for an app that fails to start, failed after repeated failures, and stopped once it is restarted', async () => {
    plant('broken', 'crash-on-start')
    make().refresh()
    await heardTimes(1)
    heard = []

    await rt.tools({ projectId: 'p1', appId: 'broken' }).catch(() => {})
    await until(() => heard.at(-1), (h) => h === 'broken:crashed')
    expect(rt.list().find((a) => a.appId === 'broken')?.error).toContain('fixture: cannot open the thing it needs')

    await rt.tools({ projectId: 'p1', appId: 'broken' }).catch(() => {})
    await until(() => heard.at(-1), (h) => h === 'broken:failed')

    await rt.restart({ projectId: 'p1', appId: 'broken' })
    await until(() => heard.at(-1), (h) => h === 'broken:stopped')
  })

  it('broadcasts when a running app dies mid-call', async () => {
    plant('dies', 'mediation')
    make().refresh()
    await heardTimes(1)
    await rt.tools({ projectId: 'p1', appId: 'dies' })
    await until(() => heard.at(-1), (h) => h === 'dies:running')

    await rt.call({ projectId: 'p1', appId: 'dies' }, 'crash', {}, { kind: 'session', sessionId: 's1' })
    await until(() => heard.at(-1), (h) => h === 'dies:crashed')
  })

  it('also broadcasts an app whose reason was cleared by restarting (crashed → stopped)', async () => {
    plant('dies', 'mediation')
    make().refresh()
    await heardTimes(1)
    await rt.call({ projectId: 'p1', appId: 'dies' }, 'crash', {}, { kind: 'session', sessionId: 's1' })
    await until(() => heard.at(-1), (h) => h === 'dies:crashed')

    await rt.restart({ projectId: 'p1', appId: 'dies' })
    await until(() => heard.at(-1), (h) => h === 'dies:stopped')
  })
})
