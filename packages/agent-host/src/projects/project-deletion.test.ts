import { afterEach, describe, expect, it, vi } from 'vitest'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { ProjectDeletion, type ProjectDeletionHost } from './project-deletion.js'

const roots: string[] = []
afterEach(async () => {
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
      files: { forgetProject },
    })

    await deletion.deleteProject('p1')

    expect(archived).toEqual(['s1'])
    expect(deleted).toEqual(['p1'])
    expect(forgetProject).toHaveBeenCalledWith('p1', folder)
    expect(fs.existsSync(folder)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
  })
})
