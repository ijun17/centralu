import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps } from '../runtime/runtime.js'
import { scanProject } from './discovery.js'
import { MANIFEST_FILE, OLD_MANIFEST_FILE, MAX_ICON_BYTES } from '../rules/manifest.js'
import { OLD_PROJECT_APPS, PROJECT_APPS, plantApp } from '../runtime/test-helpers.js'
import { SLOW, eventually } from '../../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { linkDir } from '../../link.test-helpers.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC', 'base64')
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

let fixture = ''
let dataRoot = ''
let projRoot = ''
let projects: { id: string; path: string; trusted: boolean }[] = []
let rt: ExternalApps

const byId = (id: string) => rt.list().find((a) => a.appId === id)

beforeEach(() => {
  fixture = tempRoot('cc-apps-disc-')
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
  projects = [{ id: 'p1', path: projRoot, trusted: false }]
  rt = new ExternalApps({ projects: () => projects, dataRoot, reservedIds: ['control'], watchFlushMs: 40 })
})

afterEach(async () => {
  rt.dispose()
  await removeTree(fixture)
})

describe('discovery', () => {
  it('finds a project\'s inner apps and its root app, each with its project\'s trust, and none in the data folder', () => {
    plantApp(join(projRoot, ...PROJECT_APPS), 'notes')
    projects.push({ id: 'p2', path: plantApp(join(fixture, 'own'), 'timer'), trusted: true })
    plantApp(join(dataRoot, 'apps'), 'left')
    rt.refresh()

    expect(byId('notes')).toMatchObject({ projectId: 'p1', trusted: false, status: 'untrusted', name: 'App notes', error: null })
    expect(byId('timer')).toMatchObject({ projectId: 'p2', root: true, trusted: true, status: 'stopped' })
    expect(byId('left')).toBeUndefined()
    expect(byId('notes')?.dir).toBe(join(projRoot, '.centralu', 'addons', 'notes'))
  })

  it('still finds an add-on by the names it had as an app: its folder and its manifest file', () => {
    const inner = plantApp(join(projRoot, ...OLD_PROJECT_APPS), 'notes')
    renameSync(join(inner, MANIFEST_FILE), join(inner, OLD_MANIFEST_FILE))
    plantApp(join(projRoot, ...PROJECT_APPS), 'board')
    writeFileSync(join(projRoot, OLD_MANIFEST_FILE), JSON.stringify({ manifestVersion: 1, id: 'rooted', name: 'Rooted', version: '1', description: 'x', server: { command: 'node' } }))
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.error])).toEqual([['board', null], ['notes', null], ['rooted', null]])
    expect(byId('notes')?.dir).toBe(inner)

    writeFileSync(join(inner, OLD_MANIFEST_FILE), '{ nope')
    rt.refresh()
    expect(byId('notes')?.error).toContain('centralu.app.json is not JSON')
  })

  it('takes the new name where both are there, in one folder and between the two folders', () => {
    const inner = plantApp(join(projRoot, ...PROJECT_APPS), 'notes', { name: 'New file' })
    writeFileSync(join(inner, OLD_MANIFEST_FILE), '{ nope')
    plantApp(join(projRoot, ...OLD_PROJECT_APPS), 'notes', { name: 'Old folder' })
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.name, a.dir])).toEqual([['notes', 'New file', inner]])
  })

  it('keeps the add-on in the old place while its folder in the new place has no manifest', () => {
    const old = plantApp(join(projRoot, ...OLD_PROJECT_APPS), 'notes')
    mkdirSync(join(projRoot, ...PROJECT_APPS, 'notes', 'data'), { recursive: true })
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.dir, a.error])).toEqual([['notes', old, null]])
  })

  it('watches the add-on folders in the old place and in the new one', () => {
    plantApp(join(projRoot, ...OLD_PROJECT_APPS), 'notes')
    plantApp(join(projRoot, ...PROJECT_APPS), 'board')
    expect(scanProject(projRoot).watch).toEqual(expect.arrayContaining(['.centralu/apps', '.centralu/apps/notes', '.centralu/addons', '.centralu/addons/board']))
  })

  it('follows an add-on whose folder moves from the old place to the new one unchanged', () => {
    const old = plantApp(join(projRoot, ...OLD_PROJECT_APPS), 'notes')
    rt.refresh()
    expect(byId('notes')?.dir).toBe(old)
    mkdirSync(join(projRoot, ...PROJECT_APPS), { recursive: true })
    const moved = join(projRoot, ...PROJECT_APPS, 'notes')
    renameSync(old, moved)
    rt.refresh()
    expect(byId('notes')?.dir).toBe(moved)
  })

  it('the panel span an app recommends on the grid is in the list, clamped, and absent when the manifest has none', () => {
    plantApp(join(projRoot, ...PROJECT_APPS), 'board', { view: { span: { cols: 2, rows: 1 } } })
    plantApp(join(projRoot, ...PROJECT_APPS), 'wide', { view: { span: { cols: 12, rows: 1 } } })
    plantApp(join(projRoot, ...PROJECT_APPS), 'timer')
    rt.refresh()
    expect(byId('board')?.span).toEqual({ cols: 2, rows: 1 })
    expect(byId('wide')?.span).toEqual({ cols: 4, rows: 1 })
    expect(byId('wide')?.warnings).toContain('view.span: each side is 1 to 4 cells — read as 4 × 1')
    expect(byId('timer')).not.toHaveProperty('span')
  })

  it('the image a manifest names as its icon is in the list, and a new image replaces it', () => {
    const inner = plantApp(join(projRoot, ...PROJECT_APPS), 'notes', { icon: 'art/icon.png' })
    mkdirSync(join(inner, 'art'))
    writeFileSync(join(inner, 'art', 'icon.png'), PNG)
    writeFileSync(join(projRoot, MANIFEST_FILE), JSON.stringify({ manifestVersion: 1, id: 'rooted', name: 'Rooted', version: '1', description: 'a root add-on', server: { command: 'node' }, icon: 'icon.gif' }))
    writeFileSync(join(projRoot, 'icon.gif'), GIF)
    rt.refresh()
    expect(byId('notes')).toMatchObject({ icon: { mime: 'image/png', data: PNG.toString('base64') }, warnings: [] })
    expect(byId('rooted')).toMatchObject({ root: true, icon: { mime: 'image/gif', data: GIF.toString('base64') } })

    writeFileSync(join(inner, 'art', 'icon.png'), GIF)
    rt.refresh()
    expect(byId('notes')?.icon).toEqual({ mime: 'image/gif', data: GIF.toString('base64') })
  })

  it('an icon that cannot be shown leaves the app as it is, with no icon and the reason as a warning', () => {
    writeFileSync(join(projRoot, 'outside.png'), PNG)
    const bad: Record<string, { icon: string; bytes?: Buffer | string; why: string }> = {
      gone: { icon: 'icon.png', why: 'there is no such file' },
      markup: { icon: 'icon.svg', bytes: '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', why: 'it is not a PNG, JPEG, GIF, WebP or BMP image' },
      cut: { icon: 'icon.png', bytes: PNG.subarray(0, 30), why: 'the file is cut short (30 bytes): it may still be being written' },
      big: { icon: 'icon.png', bytes: Buffer.concat([PNG, Buffer.alloc(MAX_ICON_BYTES)]), why: `it is over ${MAX_ICON_BYTES} bytes (${PNG.length + MAX_ICON_BYTES} bytes)` },
      folder: { icon: '.', why: 'it is not a file' },
      away: { icon: '../../../outside.png', why: 'Path is outside the project' },
    }
    for (const [id, { icon, bytes }] of Object.entries(bad)) {
      const dir = plantApp(join(projRoot, ...PROJECT_APPS), id, { icon })
      if (bytes !== undefined) writeFileSync(join(dir, icon), bytes)
    }
    rt.refresh()
    for (const [id, { icon, why }] of Object.entries(bad)) {
      expect(byId(id), id).toMatchObject({ name: `App ${id}`, error: null, warnings: [`icon: ${icon} is not shown — ${why}`] })
      expect(byId(id), id).not.toHaveProperty('icon')
    }
  })

  it('turning trust on and rescanning makes the app startable — turning it off blocks it again', () => {
    plantApp(join(projRoot, ...PROJECT_APPS), 'notes')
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
    const apps = join(projRoot, ...PROJECT_APPS)
    plantApp(apps, 'broken', {}, '{ nope')
    plantApp(apps, 'renamed', { id: 'other-id' })
    plantApp(apps, 'control')
    mkdirSync(join(apps, 'half-made'))
    writeFileSync(join(apps, 'stray-file.txt'), 'not an add-on')
    rt.refresh()

    expect(byId('broken')).toMatchObject({ status: 'invalid', error: expect.stringContaining('is not JSON') })
    expect(byId('renamed')).toMatchObject({ status: 'invalid', error: expect.stringContaining('the folder name (renamed)') })
    expect(byId('control')).toMatchObject({ status: 'invalid', error: expect.stringContaining('is reserved') })
    expect(byId('half-made')).toMatchObject({ status: 'invalid', error: expect.stringContaining(`there is no ${MANIFEST_FILE}`) })
    expect(rt.list().map((a) => a.appId).sort()).toEqual(['broken', 'control', 'half-made', 'renamed'])
  })

  it('does not follow an app folder link that points outside its root — what watching rejects is not discovered either', () => {
    const outside = join(fixture, 'outside')
    plantApp(outside, 'escapee')
    const apps = join(projRoot, ...PROJECT_APPS)
    mkdirSync(apps, { recursive: true })
    linkDir(join(outside, 'escapee'), join(apps, 'escapee'))
    rt.refresh()

    expect(byId('escapee')).toMatchObject({ status: 'invalid', error: expect.stringContaining('a link that points outside its root') })
    expect(byId('escapee')?.name).toBeNull()
  })

  it('an app in a project no longer registered also drops out of the list', () => {
    plantApp(join(projRoot, ...PROJECT_APPS), 'notes')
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
    const apps = join(projRoot, ...PROJECT_APPS)

    rt.refresh()
    await expectHeard(heard, '', () => plantApp(apps, 'notes'), () => rmSync(join(projRoot, '.centralu'), { recursive: true }))

    rt.refresh()
    await expectHeard(heard, '.centralu/addons/notes', () => plantApp(apps, 'notes', { name: 'Renamed notes' }))
    await expectHeard(heard, '.centralu/addons', () => rmSync(join(apps, 'notes'), { recursive: true }), () => plantApp(apps, 'notes'))
  }, (3 * EVENT_DEADLINE_MS + 5_000) * SLOW)

  it('the list follows once an event is received — injects the exact event watching would deliver and checks it with no waiting', () => {
    const deliver = watcher().onChange
    const apps = join(projRoot, ...PROJECT_APPS)
    rt.refresh()
    expect(rt.list().filter((a) => a.projectId === 'p1')).toEqual([])

    plantApp(apps, 'notes')
    expect(byId('notes')).toBeUndefined()
    deliver('p1', [''])
    expect(byId('notes')?.name).toBe('App notes')

    plantApp(apps, 'notes', { name: 'Renamed notes' })
    expect(byId('notes')?.name).toBe('App notes')
    deliver('p1', ['.centralu/addons/notes'])
    expect(byId('notes')?.name).toBe('Renamed notes')

    rmSync(join(apps, 'notes'), { recursive: true })
    expect(byId('notes')).toBeDefined()
    deliver('p1', ['.centralu/addons'])
    expect(byId('notes')).toBeUndefined()
  })
})
