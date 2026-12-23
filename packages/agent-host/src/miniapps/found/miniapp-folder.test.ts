import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { MANIFEST_FILE, MAX_ICON_BYTES, OLD_MANIFEST_FILE } from '../rules/manifest.js'
import { Miniapps } from '../runtime/runtime.js'
import { OLD_PROJECT_MINIAPPS, PROJECT_MINIAPPS, plantMiniapp } from '../runtime/test-helpers.js'
import { scanProject } from './discovery.js'

const { files, paths } = realOs()
const { join } = paths.path

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC', 'base64')
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

let projRoot = ''
let rt: Miniapps

const byId = (id: string) => rt.list().find((a) => a.appId === id)

beforeEach(() => {
  projRoot = tempRoot('cc-miniapp-folder-')
  rt = new Miniapps({ projects: () => [{ id: 'p1', path: projRoot, trusted: false }], dataRoot: join(projRoot, 'data'), reservedIds: [] })
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(projRoot)
})

describe('the names a mini app had as an app', () => {
  it('still finds a mini app by the names it had as an app: its folder and its manifest file', () => {
    const inner = plantMiniapp(join(projRoot, ...OLD_PROJECT_MINIAPPS), 'notes')
    files.renameSync(join(inner, MANIFEST_FILE), join(inner, OLD_MANIFEST_FILE))
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'board')
    files.writeFileSync(join(projRoot, OLD_MANIFEST_FILE), JSON.stringify({ manifestVersion: 1, id: 'rooted', name: 'Rooted', version: '1', description: 'x', server: { command: 'node' } }))
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.error])).toEqual([['board', null], ['notes', null], ['rooted', null]])
    expect(byId('notes')?.dir).toBe(inner)

    files.writeFileSync(join(inner, OLD_MANIFEST_FILE), '{ nope')
    rt.refresh()
    expect(byId('notes')?.error).toContain('centralu.app.json is not JSON')
  })

  it('takes the new name where both are there, in one folder and between the two folders', () => {
    const inner = plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes', { name: 'New file' })
    files.writeFileSync(join(inner, OLD_MANIFEST_FILE), '{ nope')
    plantMiniapp(join(projRoot, ...OLD_PROJECT_MINIAPPS), 'notes', { name: 'Old folder' })
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.name, a.dir])).toEqual([['notes', 'New file', inner]])
  })

  it('keeps the mini app in the old place while its folder in the new place has no manifest', () => {
    const old = plantMiniapp(join(projRoot, ...OLD_PROJECT_MINIAPPS), 'notes')
    files.mkdirSync(join(projRoot, ...PROJECT_MINIAPPS, 'notes', 'data'), { recursive: true })
    rt.refresh()
    expect(rt.list().map((a) => [a.appId, a.dir, a.error])).toEqual([['notes', old, null]])
  })

  it('watches the mini app folders in the old place and in the new one', () => {
    plantMiniapp(join(projRoot, ...OLD_PROJECT_MINIAPPS), 'notes')
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'board')
    expect(scanProject(projRoot).watch).toEqual(expect.arrayContaining(['.centralu/apps', '.centralu/apps/notes', '.centralu/miniapps', '.centralu/miniapps/board']))
  })

  it('follows a mini app whose folder moves from the old place to the new one unchanged', () => {
    const old = plantMiniapp(join(projRoot, ...OLD_PROJECT_MINIAPPS), 'notes')
    rt.refresh()
    expect(byId('notes')?.dir).toBe(old)
    files.mkdirSync(join(projRoot, ...PROJECT_MINIAPPS), { recursive: true })
    const moved = join(projRoot, ...PROJECT_MINIAPPS, 'notes')
    files.renameSync(old, moved)
    rt.refresh()
    expect(byId('notes')?.dir).toBe(moved)
  })
})

describe('the icon a manifest names', () => {
  it('the image a manifest names as its icon is in the list, and a new image replaces it', () => {
    const inner = plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes', { icon: 'art/icon.png' })
    files.mkdirSync(join(inner, 'art'))
    files.writeFileSync(join(inner, 'art', 'icon.png'), PNG)
    files.writeFileSync(join(projRoot, MANIFEST_FILE), JSON.stringify({ manifestVersion: 1, id: 'rooted', name: 'Rooted', version: '1', description: 'a root mini app', server: { command: 'node' }, icon: 'icon.gif' }))
    files.writeFileSync(join(projRoot, 'icon.gif'), GIF)
    rt.refresh()
    expect(byId('notes')).toMatchObject({ icon: { mime: 'image/png', data: PNG.toString('base64') }, warnings: [] })
    expect(byId('rooted')).toMatchObject({ root: true, icon: { mime: 'image/gif', data: GIF.toString('base64') } })

    files.writeFileSync(join(inner, 'art', 'icon.png'), GIF)
    rt.refresh()
    expect(byId('notes')?.icon).toEqual({ mime: 'image/gif', data: GIF.toString('base64') })
  })

  it('an icon that cannot be shown leaves the app as it is, with no icon and the reason as a warning', () => {
    files.writeFileSync(join(projRoot, 'outside.png'), PNG)
    const bad: Record<string, { icon: string; bytes?: Buffer | string; why: string }> = {
      gone: { icon: 'icon.png', why: 'there is no such file' },
      markup: { icon: 'icon.svg', bytes: '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', why: 'it is not a PNG, JPEG, GIF, WebP or BMP image' },
      cut: { icon: 'icon.png', bytes: PNG.subarray(0, 30), why: 'the file is cut short (30 bytes): it may still be being written' },
      big: { icon: 'icon.png', bytes: Buffer.concat([PNG, Buffer.alloc(MAX_ICON_BYTES)]), why: `it is over ${MAX_ICON_BYTES} bytes (${PNG.length + MAX_ICON_BYTES} bytes)` },
      folder: { icon: '.', why: 'it is not a file' },
      away: { icon: '../../../outside.png', why: 'Path is outside the project' },
    }
    for (const [id, { icon, bytes }] of Object.entries(bad)) {
      const dir = plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), id, { icon })
      if (bytes !== undefined) files.writeFileSync(join(dir, icon), bytes)
    }
    rt.refresh()
    for (const [id, { icon, why }] of Object.entries(bad)) {
      expect(byId(id), id).toMatchObject({ name: `App ${id}`, error: null, warnings: [`icon: ${icon} is not shown — ${why}`] })
      expect(byId(id), id).not.toHaveProperty('icon')
    }
  })
})
