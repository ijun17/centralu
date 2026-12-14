import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps, MANIFEST_FILE } from './runtime.js'
import { MANIFEST_VERSION } from './manifest.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { realOs } from '../../os/real.js'

const { files: { mkdirSync, renameSync, writeFileSync }, paths: { path: { join } } } = realOs()

let root: string
let rt: ExternalApps

const plant = (project: string, id: string): string => {
  const dir = join(root, project, 'clone', '.centralu', 'apps', id)
  mkdirSync(dir, { recursive: true })
  const manifest = { manifestVersion: MANIFEST_VERSION, id, name: `App ${id}`, version: '1.0.0', description: 'd', server: { command: 'node', args: ['server.mjs'] } }
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest))
  return join(root, project, 'clone')
}

const listed = () => rt.list().map((a) => `${a.projectId}/${a.appId}`).sort()

const movable = (folder: string): boolean => {
  try {
    renameSync(folder, `${folder}-moved`)
  } catch {
    return false
  }
  renameSync(`${folder}-moved`, folder)
  return true
}

beforeEach(() => {
  root = tempRoot('cc-release-project-')
  mkdirSync(join(root, 'data'))
  const projects = [
    { id: 'place', path: plant('place', 'board'), trusted: true },
    { id: 'hub', path: plant('hub', 'board'), trusted: true },
  ]
  rt = new ExternalApps({ projects: () => projects, dataRoot: join(root, 'data'), reservedIds: [] })
  rt.refresh()
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

describe('releasing one project for a while (#2932)', () => {
  it('lets go of that project alone while the work runs, a rescan in the meantime included, and takes it back after', async () => {
    expect(listed()).toEqual(['hub/board', 'place/board'])
    const during = await rt.releaseProject('place', async () => {
      rt.refresh()
      return listed()
    })
    expect(during).toEqual(['hub/board'])
    expect(listed()).toEqual(['hub/board', 'place/board'])
  })

  it('keeps the project let go of until the last of two overlapping releases ends', async () => {
    let endInner: () => void = () => {}
    const inner = rt.releaseProject('place', () => new Promise<void>((resolve) => (endInner = resolve)))
    const outer = rt.releaseProject('place', async () => {
      endInner()
      await inner
      rt.refresh()
      return listed()
    })
    expect(await outer).toEqual(['hub/board'])
    expect(listed()).toEqual(['hub/board', 'place/board'])
  })

  it('takes the project back when the work fails', async () => {
    await expect(rt.releaseProject('place', async () => Promise.reject(new Error('could not be moved')))).rejects.toThrow('could not be moved')
    expect(listed()).toEqual(['hub/board', 'place/board'])
  })

  it.runIf(process.platform === 'win32')('on Windows, the released folder can be moved while another project stays watched, and is watched again after', async () => {
    const place = join(root, 'place')
    const hub = join(root, 'hub')
    expect([movable(place), movable(hub)]).toEqual([false, false])
    const during = await rt.releaseProject('place', async () => [movable(place), movable(hub)])
    expect(during).toEqual([true, false])
    expect(movable(place)).toBe(false)
  })
})
