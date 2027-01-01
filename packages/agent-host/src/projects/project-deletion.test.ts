import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { realOs } from '../os/real.js'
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
    const ended: string[] = []
    const emitted: unknown[] = []
    const host = {
      emit: (e: unknown) => void emitted.push(e),
      meta: new Map([['s1', { id: 's1', projectId: 'p1' }]]),
      store: { trash: { deleteProject: (id: string) => void deleted.push(id) } },
      trashWithProject: async (id: string) => void archived.push(id),
      forgetProjectApps: vi.fn(),
      endSchedules: (id: string) => void ended.push(id),
      worktreeRoot: path.join(root, 'worktrees'),
    } as unknown as ProjectDeletionHost
    const forgetProject = vi.fn()
    const deletion = new ProjectDeletion(host, {
      registry: { projectRow: () => ({ path: folder }) } as never,
      files: { forgetProject, releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() },
    })

    await deletion.deleteProject('p1')

    expect(archived).toEqual(['s1'])
    expect(ended).toEqual(['p1'])
    expect(deleted).toEqual(['p1'])
    expect(forgetProject).toHaveBeenCalledWith('p1', folder)
    expect(fs.existsSync(folder)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
  })

  async function removalHeld() {
    const root = tempRoot('cc-sweep-places-')
    roots.push(root)
    const { files: fs, paths: { path } } = realOs()
    const [id, unfinished] = [randomUUID(), randomUUID()]
    const places = path.join(root, 'worktrees', 'places')
    for (const name of [unfinished, `.gone-${id}`]) fs.mkdirSync(path.join(places, name, 'shop'), { recursive: true })
    const forgetPlace = vi.fn()
    const deleteProject = vi.fn()
    const host = {
      emit: vi.fn(),
      forgetProjectApps: vi.fn(),
      endSchedules: vi.fn(),
      meta: new Map(),
      store: {
        projects: { placeOf: (of: string) => (of === id ? { hubId: 'hub', projectId: 'p' } : undefined), unfinishedPlaces: () => [unfinished], forgetPlace },
        trash: { deleteProject },
      },
      worktreeRoot: path.join(root, 'worktrees'),
    } as unknown as ProjectDeletionHost
    const deletion = new ProjectDeletion(host, { registry: { projectRow: () => undefined }, files: { forgetProject: vi.fn(), releaseWatchers: <T,>(_id: string, during: () => Promise<T>) => during() } })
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
    return { deletion, id, release, forgetPlace, deleteProject, left: () => fs.readdirSync(places).sort(), unfinished }
  }

  it('what a stopped host left is removed while the host goes on, with the record of a place whose removal was cut off (#3164)', async () => {
    const { deletion, id, release, forgetPlace, deleteProject, left, unfinished } = await removalHeld()

    deletion.sweepUnfinishedPlaces()
    await new Promise((resolve) => setImmediate(resolve))
    expect([forgetPlace.mock.calls.length, deleteProject.mock.calls.length, left()]).toEqual([0, 0, [`.gone-${id}`, unfinished].sort()])

    release()
    await vi.waitFor(() => expect(left()).toEqual([]), 10_000 * SLOW)
    await vi.waitFor(() => expect([forgetPlace.mock.calls, deleteProject.mock.calls]).toEqual([[[unfinished]], [[id]]]))
  })

  it('a quit does not wait for a folder that takes long to remove, and leaves its record for the next start (#3164)', async () => {
    const { deletion, forgetPlace, deleteProject, left, id, unfinished } = await removalHeld()

    deletion.sweepUnfinishedPlaces()
    await deletion.stop()

    expect([forgetPlace.mock.calls.length, deleteProject.mock.calls.length, left()]).toEqual([0, 0, [`.gone-${id}`, unfinished].sort()])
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
