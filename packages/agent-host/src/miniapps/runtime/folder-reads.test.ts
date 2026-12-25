import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderFingerprint } from '../found/fingerprint.js'
import { realOs } from '../../os/real.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { Miniapps } from './runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from './test-helpers.js'

vi.mock('../found/fingerprint.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../found/fingerprint.js')>()
  return { ...real, folderFingerprint: vi.fn(real.folderFingerprint) }
})

useWarmProcessTable()

const { files, paths, env } = realOs()
const { join, basename } = paths.path

const FIXTURE = paths.fromFileUrl(new URL('./test-fixtures/env-app.mjs', import.meta.url))
const NEVER_MS = 60 * 60_000
const server = { command: env.execPath, args: [FIXTURE] }

const reads = vi.mocked(folderFingerprint)
const foldersRead = () => reads.mock.calls.map(([dir]) => basename(dir))

let fixture = ''
let projRoot = ''
let reloaded: string[] = []
let rt: Miniapps

const start = (appId: string) => rt.tools({ projectId: 'p1', appId })
const plant = (id: string) => plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), id, { server })
const changed = (...dirs: string[]) => (rt as unknown as { watchers: { onChange(key: string, dirs: string[]): void } }).watchers.onChange('p1', dirs)
const folderOf = (id: string) => [...PROJECT_MINIAPPS, id].join('/')

beforeEach(() => {
  fixture = tempRoot('cc-app-folder-reads-')
  projRoot = join(fixture, 'proj')
  const dataRoot = join(fixture, 'data')
  files.mkdirSync(projRoot)
  files.mkdirSync(dataRoot)
  reloaded = []
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    watchFlushMs: NEVER_MS,
    timing: { idleMs: NEVER_MS, graceMs: 1_000, reloadQuietMs: 300 },
    emitChanged: (ref) => void reloaded.push(ref.appId),
  })
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(fixture)
})

describe('how often a mini app folder is read', () => {
  it('a start reads it before and when it is ready', async () => {
    plant('notes')
    rt.refresh()
    reads.mockClear()
    await start('notes')
    expect(foldersRead()).toEqual(['notes', 'notes'])
  })

  it('an event outside every mini app folder reads none', async () => {
    plant('board')
    plant('notes')
    rt.refresh()
    await start('board')
    await start('notes')
    reads.mockClear()
    changed('', '.git', 'src')
    changed(folderOf('notes'))
    await until(foldersRead, (dirs) => dirs.length > 0)
    expect(foldersRead()).toEqual(['notes'])
  })

  it('a save reads the saved one once, and once more for its new start', async () => {
    plant('board')
    const notes = plant('notes')
    rt.refresh()
    await start('board')
    await start('notes')
    reads.mockClear()
    for (const version of ['1', '2', '3']) {
      files.writeFileSync(join(notes, 'version.txt'), version)
      changed(folderOf('notes'))
    }
    await until(() => reloaded, (ids) => ids.length > 0)
    expect(reloaded).toEqual(['notes'])
    expect(foldersRead()).toEqual(['notes', 'notes'])
  })

  it('a change anywhere in the project reads a root mini app, and one in the folder around it a mini app inside', async () => {
    plantMiniapp(fixture, 'proj', { server })
    plant('notes')
    rt.refresh()
    await start('proj')
    await start('notes')
    reads.mockClear()
    changed('src')
    await until(foldersRead, (dirs) => dirs.length > 0)
    changed(PROJECT_MINIAPPS.join('/'))
    await until(foldersRead, (dirs) => dirs.length > 2)
    expect(foldersRead().sort()).toEqual(['notes', 'proj', 'proj'])
  })

  it('a stopped one is not read when its folder changes', async () => {
    plant('board')
    plant('notes')
    rt.refresh()
    await start('board')
    await start('notes')
    await rt.restart({ projectId: 'p1', appId: 'board' })
    reads.mockClear()
    changed(folderOf('board'))
    changed(folderOf('notes'))
    await until(foldersRead, (dirs) => dirs.length > 0)
    expect(foldersRead()).toEqual(['notes'])
  })
})
