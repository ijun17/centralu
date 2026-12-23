import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps } from '../runtime/runtime.js'
import { MANIFEST_FILE } from '../rules/manifest.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../runtime/test-helpers.js'
import { SLOW, eventually } from '../../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { linkDir } from '../../link.test-helpers.js'

let fixture = ''
let dataRoot = ''
let projRoot = ''
let projects: { id: string; path: string; trusted: boolean }[] = []
let rt: Miniapps

const byId = (id: string) => rt.list().find((a) => a.appId === id)

beforeEach(() => {
  fixture = tempRoot('cc-apps-disc-')
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
  projects = [{ id: 'p1', path: projRoot, trusted: false }]
  rt = new Miniapps({ projects: () => projects, dataRoot, reservedIds: ['control'], watchFlushMs: 40 })
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(fixture)
})

describe('discovery', () => {
  it('finds a project\'s inner apps and its root app, each with its project\'s trust, and none in the data folder', () => {
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes')
    projects.push({ id: 'p2', path: plantMiniapp(join(fixture, 'own'), 'timer'), trusted: true })
    plantMiniapp(join(dataRoot, 'apps'), 'left')
    rt.refresh()

    expect(byId('notes')).toMatchObject({ projectId: 'p1', trusted: false, status: 'untrusted', name: 'App notes', error: null })
    expect(byId('timer')).toMatchObject({ projectId: 'p2', root: true, trusted: true, status: 'stopped' })
    expect(byId('left')).toBeUndefined()
    expect(byId('notes')?.dir).toBe(join(projRoot, '.centralu', 'miniapps', 'notes'))
  })

  it('the panel span an app recommends on the grid is in the list, clamped, and absent when the manifest has none', () => {
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'board', { view: { span: { cols: 2, rows: 1 } } })
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'wide', { view: { span: { cols: 12, rows: 1 } } })
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'timer')
    rt.refresh()
    expect(byId('board')?.span).toEqual({ cols: 2, rows: 1 })
    expect(byId('wide')?.span).toEqual({ cols: 4, rows: 1 })
    expect(byId('wide')?.warnings).toContain('view.span: each side is 1 to 4 cells — read as 4 × 1')
    expect(byId('timer')).not.toHaveProperty('span')
  })

  it('turning trust on and rescanning makes the app startable — turning it off blocks it again', () => {
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes')
    rt.refresh()
    expect(byId('notes')?.status).toBe('untrusted')

    projects = [{ ...projects[0]!, trusted: true }]
    rt.refresh()
    expect(byId('notes')).toMatchObject({ trusted: true, status: 'stopped' })

    projects = [{ ...projects[0]!, trusted: false }]
    rt.refresh()
    expect(byId('notes')?.status).toBe('untrusted')
  })

  it('a broken app is not hidden — it shows up with its reason', () => {
    const apps = join(projRoot, ...PROJECT_MINIAPPS)
    plantMiniapp(apps, 'broken', {}, '{ nope')
    plantMiniapp(apps, 'renamed', { id: 'other-id' })
    plantMiniapp(apps, 'control')
    mkdirSync(join(apps, 'half-made'))
    writeFileSync(join(apps, 'stray-file.txt'), 'not a mini app')
    rt.refresh()

    expect(byId('broken')).toMatchObject({ status: 'invalid', error: expect.stringContaining('is not JSON') })
    expect(byId('renamed')).toMatchObject({ status: 'invalid', error: expect.stringContaining('the folder name (renamed)') })
    expect(byId('control')).toMatchObject({ status: 'invalid', error: expect.stringContaining('is reserved') })
    expect(byId('half-made')).toMatchObject({ status: 'invalid', error: expect.stringContaining(`there is no ${MANIFEST_FILE}`) })
    expect(rt.list().map((a) => a.appId).sort()).toEqual(['broken', 'control', 'half-made', 'renamed'])
  })

  it('does not follow an app folder link that points outside its root — what watching rejects is not discovered either', () => {
    const outside = join(fixture, 'outside')
    plantMiniapp(outside, 'escapee')
    const apps = join(projRoot, ...PROJECT_MINIAPPS)
    mkdirSync(apps, { recursive: true })
    linkDir(join(outside, 'escapee'), join(apps, 'escapee'))
    rt.refresh()

    expect(byId('escapee')).toMatchObject({ status: 'invalid', error: expect.stringContaining('a link that points outside its root') })
    expect(byId('escapee')?.name).toBeNull()
  })

  it('an app in a project no longer registered also drops out of the list', () => {
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes')
    rt.refresh()
    expect(byId('notes')).toBeDefined()
    projects = []
    rt.refresh()
    expect(byId('notes')).toBeUndefined()
  })
})

describe('folder watching', () => {
  const watcher = () => (rt as unknown as { watchers: { onChange: (key: string, dirs: string[]) => void } }).watchers
  const EVENT_DEADLINE_MS = 20_000
  const REDO_MS = 1_000

  async function expectHeard(heard: string[][], dir: string, change: () => void, undo?: () => void): Promise<void> {
    heard.length = 0
    change()
    let redoAt = Date.now() + REDO_MS
    await eventually(() => {
      if (heard.some((dirs) => dirs.includes(dir))) return true
      if (Date.now() >= redoAt) {
        undo?.()
        change()
        redoAt = Date.now() + REDO_MS
      }
      return false
    }, EVENT_DEADLINE_MS).catch((e: Error) => {
      throw new Error(`no event for '${dir}' arrived (${e.message}) — heard: ${JSON.stringify(heard)}`)
    })
  }

  it('watching delivers this project\'s events when an app folder is created, its manifest changes, and the folder is deleted', async () => {
    const heard: string[][] = []
    watcher().onChange = (key, dirs) => {
      if (key === 'p1') heard.push(dirs)
    }
    const apps = join(projRoot, ...PROJECT_MINIAPPS)

    rt.refresh()
    await expectHeard(heard, '', () => plantMiniapp(apps, 'notes'), () => rmSync(join(projRoot, '.centralu'), { recursive: true }))

    rt.refresh()
    await expectHeard(heard, '.centralu/miniapps/notes', () => plantMiniapp(apps, 'notes', { name: 'Renamed notes' }))
    await expectHeard(heard, '.centralu/miniapps', () => rmSync(join(apps, 'notes'), { recursive: true }), () => plantMiniapp(apps, 'notes'))
  }, (3 * EVENT_DEADLINE_MS + 5_000) * SLOW)

  it('the list follows once an event is received — injects the exact event watching would deliver and checks it with no waiting', () => {
    const deliver = watcher().onChange
    const apps = join(projRoot, ...PROJECT_MINIAPPS)
    rt.refresh()
    expect(rt.list().filter((a) => a.projectId === 'p1')).toEqual([])

    plantMiniapp(apps, 'notes')
    expect(byId('notes')).toBeUndefined()
    deliver('p1', [''])
    expect(byId('notes')?.name).toBe('App notes')

    plantMiniapp(apps, 'notes', { name: 'Renamed notes' })
    expect(byId('notes')?.name).toBe('App notes')
    deliver('p1', ['.centralu/miniapps/notes'])
    expect(byId('notes')?.name).toBe('Renamed notes')

    rmSync(join(apps, 'notes'), { recursive: true })
    expect(byId('notes')).toBeDefined()
    deliver('p1', ['.centralu/miniapps'])
    expect(byId('notes')).toBeUndefined()
  })
})
