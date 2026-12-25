import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { realOs } from '../os/real.js'
import { runGit } from '../dev-services/git-exec.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { ProjectDeletion, type ProjectDeletionHost } from './project-deletion.js'
import { TrashRefused } from '../os/trash.js'
import { SLOW } from '../../../../tooling/test-timing.js'

const roots: string[] = []
let endHold = async () => {}
afterEach(async () => {
  await endHold()
  endHold = async () => {}
  await Promise.all(roots.splice(0).map(removeTree))
})

describe('deleting a project', () => {
  it("never touches the project's folder: the host deletes the row and archives the sessions, and the folder with its file is still there (#2865)", async () => {
    const root = tempRoot('cc-delete-project-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const folder = path.join(root, 'shop')
    const file = path.join(folder, 'notes.txt')
    fs.mkdirSync(folder)
    fs.writeFileSync(file, 'keep me')
    const deleted: string[] = []
    const archived: string[] = []
    const emitted: unknown[] = []
    const host = {
      emit: (e: unknown) => void emitted.push(e),
      meta: new Map([['s1', { id: 's1', projectId: 'p1' }]]),
      store: { trash: { deleteProject: (id: string) => void deleted.push(id) } },
      trashWithProject: async (id: string) => void archived.push(id),
      forgetProjectApps: vi.fn(),
      worktreeRoot: path.join(root, 'worktrees'),
    } as unknown as ProjectDeletionHost
    const forgetProject = vi.fn()
    const deletion = new ProjectDeletion(host, {
      registry: { projectRow: () => ({ path: folder }) } as never,
      files: { forgetProject, releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() },
    })

    await deletion.deleteProject('p1')

    expect(archived).toEqual(['s1'])
    expect(deleted).toEqual(['p1'])
    expect(forgetProject).toHaveBeenCalledWith('p1', folder)
    expect(fs.existsSync(folder)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
  })

  it('a place backs off when a session starts in it while its clone is read, or is being started in it (#2920)', async () => {
    const root = tempRoot('cc-settle-place-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const id = randomUUID()
    const clone = path.join(root, 'worktrees', 'places', id, 'shop')
    fs.mkdirSync(clone, { recursive: true })
    await runGit(clone, ['init', '-q'])
    let reads = 0
    const arrived = [{ id: 's1', projectId: id }]
    const host = {
      emit: vi.fn(),
      meta: { values: () => (++reads === 1 ? [] : arrived).values() },
      store: {
        projects: { listProjects: () => [{ id, path: clone }], placeOf: () => ({ hubId: 'hub', projectId: 'p' }) },
        sessions: { folders: () => [] },
      },
      worktreeRoot: path.join(root, 'worktrees'),
      starting: new Map(),
    } as unknown as ProjectDeletionHost
    const deletion = new ProjectDeletion(host, { registry: { projectRow: () => undefined }, files: { forgetProject: vi.fn(), releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() } })

    expect(await deletion.settlePlace(id)).toBe('left')
    expect([reads, fs.existsSync(clone)]).toEqual([2, true])
    arrived.length = 0
    host.starting.set('s2', { projectId: null, cwd: clone, row: null, early: [] })
    expect(await deletion.settlePlace(id)).toBe('left')
    expect(fs.existsSync(clone)).toBe(true)
  })

  async function removalHeld() {
    const root = tempRoot('cc-sweep-places-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const [id, unfinished] = [randomUUID(), randomUUID()]
    const places = path.join(root, 'worktrees', 'places')
    const clone = path.join(places, id, 'shop')
    fs.mkdirSync(clone, { recursive: true })
    await runGit(clone, ['init', '-q'])
    for (const name of [unfinished, `.gone-${id}`]) fs.mkdirSync(path.join(places, name, 'shop'), { recursive: true })
    const listProjects = vi.fn(() => [{ id, path: clone }])
    const forgetPlace = vi.fn()
    const folders = vi.fn(() => [{ id: 's1', cwd: clone }])
    const meta = new Map<string, { id: string; projectId: string }>()
    const host = {
      emit: vi.fn(),
      forgetProjectApps: vi.fn(),
      meta,
      store: {
        projects: { listProjects, placeOf: () => ({ hubId: 'hub', projectId: 'p' }), unfinishedPlaces: () => [unfinished], forgetPlace },
        sessions: { folders },
        trash: { deleteProject: vi.fn() },
      },
      worktreeRoot: path.join(root, 'worktrees'),
      starting: new Map(),
    } as unknown as ProjectDeletionHost
    const watchersLetGo = vi.fn()
    const deletion = new ProjectDeletion(host, { registry: { projectRow: () => undefined }, files: { forgetProject: vi.fn(), releaseWatchers: <T,>(of: string, during: () => Promise<T>) => (watchersLetGo(of), during()) } })
    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    const rm = fs.promises.rm
    const spy = vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, o) => {
      await released
      return rm(target, o)
    })
    endHold = async () => {
      release()
      await Promise.allSettled(spy.mock.results.map((r) => r.value))
      spy.mockRestore()
    }
    return { deletion, id, clone, meta, release, watchersLetGo, listProjects, folders, forgetPlace, left: () => fs.readdirSync(places).sort(), unfinished }
  }

  it('what a stopped host left is removed while the host goes on, and no place is settled before it is gone (#3164)', async () => {
    const { deletion, id, release, listProjects, forgetPlace, left, unfinished } = await removalHeld()

    deletion.sweepUnfinishedPlaces()
    const settled = deletion.settlePlace(id)
    await new Promise((resolve) => setImmediate(resolve))
    expect([listProjects.mock.calls.length, forgetPlace.mock.calls.length, left()]).toEqual([0, 0, [`.gone-${id}`, id, unfinished].sort()])

    release()
    expect(await settled).toBe('gone')
    expect([forgetPlace.mock.calls, left()]).toEqual([[[unfinished]], []])
  })

  it('a session that ends while what a stopped host left is removed does not keep its place', async () => {
    const { deletion, id, meta, release, left } = await removalHeld()
    meta.set('s1', { id: 's1', projectId: 'other' })

    deletion.sweepUnfinishedPlaces()
    const settled = deletion.settlePlaces([id])
    await new Promise((resolve) => setImmediate(resolve))
    meta.clear()

    release()
    await settled
    expect(left()).toEqual([])
  })

  it('a session that ends while an earlier place is settled does not keep its place', async () => {
    const { deletion, id, meta, release, listProjects, left } = await removalHeld()
    release()
    meta.set('s1', { id: 's1', projectId: 'other' })
    listProjects.mockImplementationOnce(() => (meta.clear(), []))

    deletion.sweepUnfinishedPlaces()
    await deletion.settlePlaces(['earlier', id])
    expect(left()).toEqual([])
  })

  it('a place with unsaved work that a session of another project still uses is left, not kept as unused', async () => {
    const { deletion, id, clone, meta } = await removalHeld()
    realOs().files.writeFileSync(realOs().paths.path.join(clone, 'draft.txt'), 'unsaved')
    meta.set('s1', { id: 's1', projectId: 'other' })

    expect(await deletion.settlePlace(id, [clone])).toBe('left')
  })

  it('a place that a session came into after the folders in use were read is left without letting go of its watchers', async () => {
    const { deletion, id, meta, watchersLetGo } = await removalHeld()
    meta.set('s1', { id: 's1', projectId: 'other' })

    expect([await deletion.settlePlace(id, []), watchersLetGo.mock.calls.length]).toEqual(['left', 0])
  })

  it('a quit does not wait for a folder that takes long to remove, and leaves its record for the next start (#3164)', async () => {
    const { deletion, folders, forgetPlace, listProjects, left, id, unfinished } = await removalHeld()

    deletion.sweepUnfinishedPlaces()
    const settled = deletion.settlePlace(id)
    void deletion.settlePlaces([id])
    await deletion.stop()

    expect([await settled, folders.mock.calls.length, listProjects.mock.calls.length, forgetPlace.mock.calls.length, left()]).toEqual(['left', 0, 0, 0, [`.gone-${id}`, id, unfinished].sort()])
  })

  it('a place is not moved once the host is stopping, and stays where it is (#2932)', async () => {
    const root = tempRoot('cc-settle-place-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const id = randomUUID()
    const clone = path.join(root, 'worktrees', 'places', id, 'shop')
    fs.mkdirSync(clone, { recursive: true })
    await runGit(clone, ['init', '-q'])
    let reads = 0
    const host = {
      emit: vi.fn(),
      meta: { values: () => (++reads === 2 && void deletion.stop(), [].values()) },
      store: {
        projects: { listProjects: () => [{ id, path: clone }], placeOf: () => ({ hubId: 'hub', projectId: 'p' }) },
        sessions: { folders: () => [] },
      },
      worktreeRoot: path.join(root, 'worktrees'),
      starting: new Map(),
    } as unknown as ProjectDeletionHost
    const forgetProject = vi.fn()
    const deletion = new ProjectDeletion(host, { registry: { projectRow: () => undefined }, files: { forgetProject, releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() } })

    expect(await deletion.settlePlace(id)).toBe('left')
    expect([reads, fs.existsSync(clone), forgetProject.mock.calls.length]).toEqual([3, true, 0])
  })

  it('a place moved aside while a session came into it is moved back and left (#2932)', async () => {
    const root = tempRoot('cc-settle-place-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const id = randomUUID()
    const clone = path.join(root, 'worktrees', 'places', id, 'shop')
    fs.mkdirSync(clone, { recursive: true })
    await runGit(clone, ['init', '-q'])
    let reads = 0
    const host = {
      emit: vi.fn(),
      meta: { values: () => (++reads < 4 ? [] : [{ id: 's1', projectId: id }]).values() },
      store: {
        projects: { listProjects: () => [{ id, path: clone }], placeOf: () => ({ hubId: 'hub', projectId: 'p' }) },
        sessions: { folders: () => [] },
      },
      worktreeRoot: path.join(root, 'worktrees'),
      starting: new Map(),
    } as unknown as ProjectDeletionHost
    const deleteProject = vi.fn()
    const deletion = new ProjectDeletion(host, { registry: { projectRow: () => undefined }, files: { forgetProject: deleteProject, releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() } })

    expect(await deletion.settlePlace(id)).toBe('left')
    expect([reads, fs.existsSync(clone), fs.existsSync(path.join(root, 'worktrees', 'places', '.gone-' + id)), deleteProject.mock.calls.length]).toEqual([4, true, false, 0])
  })
})

describe("moving a deleted project's folder to the trash (#2874)", () => {
  const deletion = (trash: (path: string) => Promise<void>) =>
    new ProjectDeletion({} as ProjectDeletionHost, { registry: { projectRow: () => undefined }, files: { forgetProject: vi.fn(), releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() } }, trash)

  it('tries again while something still holds the folder, then says it was trashed', async () => {
    const trash = vi.fn<(path: string) => Promise<void>>().mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })).mockResolvedValue()
    expect(await deletion(trash).trashFolder('/w/shop')).toEqual({ folder: 'trashed' })
    expect(trash.mock.calls).toEqual([['/w/shop'], ['/w/shop']])
  }, 10_000 * SLOW)

  it('says in plain words that the folder stayed when something holds it past the last try', async () => {
    const trash = vi.fn<(path: string) => Promise<void>>().mockRejectedValue(Object.assign(new Error("EPERM: operation not permitted, rename 'C:\\w\\shop'"), { code: 'EPERM' }))
    expect(await deletion(trash).trashFolder('/w/shop')).toEqual({ folder: 'stayed', reason: 'a program or an open file there still holds it' })
    expect(trash).toHaveBeenCalledTimes(3)
  }, 20_000 * SLOW)

  it('says the folder stayed, with what the trash said, when it refuses', async () => {
    const trash = vi.fn<(path: string) => Promise<void>>().mockRejectedValue(new TrashRefused('D: has no Recycle Bin for this account'))
    expect(await deletion(trash).trashFolder('/w/shop')).toEqual({ folder: 'stayed', reason: 'D: has no Recycle Bin for this account' })
    expect(trash).toHaveBeenCalledTimes(1)
  })

  it('stops trying once the host is stopping, and says the folder stayed', async () => {
    const trash = vi.fn<(path: string) => Promise<void>>().mockRejectedValue(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }))
    const d = deletion(trash)
    const result = d.trashFolder('/w/shop')
    await d.stop()
    expect(await result).toEqual({ folder: 'stayed', reason: 'Centralu was stopping' })
  })
})
