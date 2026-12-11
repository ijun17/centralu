import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, ProjectInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { fixtureGit, namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { realOs } from '../os/real.js'

const { files, paths } = realOs()
const join = (...parts: string[]) => paths.path.join(...parts)

/**
 * A place (#2677): a project a linked hub has this machine make of one of its own, as `places.make` makes it: a new clone on a new branch
 * in the machine's worktrees folder, named as the hub's project, trusted, with its record of the hub and project it was made from. The
 * clone itself is of a local fixture here (`ProjectCreation.clonePlace`), an address the real clone refuses
 */
let root: string
let worktrees: string
let source: string
let store: Store
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>

const HUB = { id: 'hub-1', name: 'Mac' }
/** The connection the hub offered itself on */
const LINK = 7
const spec = { project: { id: 'p-hub', name: 'shop' }, git: 'https://github.com/me/shop.git', branch: 'centralu/fix-login-1a2b' }

beforeEach(() => {
  root = tempRoot('cc-places-')
  worktrees = join(root, 'worktrees')
  source = namedFolder(root, 'source')
  fixtureGit(source, ['init', '-q', '-b', 'main'])
  files.writeFileSync(join(source, 'README.md'), 'shop\n')
  fixtureGit(source, ['add', 'README.md'])
  fixtureGit(source, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one'])
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>()
  mgr = testHost(store, adapters, (_e: NormalizedEvent) => {}, undefined, { worktreeRoot: worktrees })
  mgr.projects.creation.clonePlace = async (_git, into) => void fixtureGit(root, ['clone', '-q', '--', source, into])
  rpc = createRpcHandler(mgr, adapters, { hubs: { offer: () => {}, on: (client) => (client === LINK ? HUB : undefined) } })
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  await removeTree(root)
})

describe('places.make', () => {
  it("makes a clone on a new branch in the worktrees folder, named as the hub's project, trusted, recorded as made from it", async () => {
    const info = (await rpc('places.make', spec, { client: LINK })) as ProjectInfo & { base: string }
    expect(info.name).toBe('shop')
    expect(info.path.startsWith(join(worktrees, 'places'))).toBe(true)
    expect(info.path.endsWith(join('', 'shop'))).toBe(true)
    expect(info.trusted).toBe(true)
    expect(info.placeOf).toEqual({ hubId: 'hub-1', projectId: 'p-hub' })
    expect(info.base).toMatch(/^main at [0-9a-f]{7,}$/)
    expect(fixtureGit(info.path, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe(spec.branch)
    expect(files.readdirSync(info.path)).toContain('README.md')
    // As every project is listed, the record with it
    expect((await rpc('projects.list', {})) as ProjectInfo[]).toEqual([expect.objectContaining({ id: info.id, placeOf: { hubId: 'hub-1', projectId: 'p-hub' } })])
  })

  it('makes a new place each time, never one made before', async () => {
    const one = (await rpc('places.make', spec, { client: LINK })) as ProjectInfo
    const two = (await rpc('places.make', spec, { client: LINK })) as ProjectInfo
    expect(two.id).not.toBe(one.id)
    expect(two.path).not.toBe(one.path)
  })

  it('is refused on a connection no hub offered itself on, and makes nothing', async () => {
    await expect(rpc('places.make', spec, { client: 8 })).rejects.toThrow('Only a linked computer makes a place here')
    await expect(rpc('places.make', spec)).rejects.toThrow('Only a linked computer makes a place here')
    expect(files.existsSync(worktrees)).toBe(false)
    expect(store.projects.listProjects()).toEqual([])
  })

  it('leaves nothing behind when the clone fails: no folder, no project, no record', async () => {
    mgr.projects.creation.clonePlace = async () => {
      throw new Error('There is no repository at https://github.com/me/shop.git (or it is private and needs a sign-in).')
    }
    await expect(rpc('places.make', spec, { client: LINK })).rejects.toThrow('There is no repository')
    expect(files.readdirSync(join(worktrees, 'places'))).toEqual([])
    expect(store.projects.listProjects()).toEqual([])
  })

  it('refuses a branch that is not one, and an address it does not clone, before making anything', async () => {
    await expect(rpc('places.make', { ...spec, branch: 'no..dots' }, { client: LINK })).rejects.toThrow('is not a branch name')
    await expect(rpc('places.make', { ...spec, git: 'ext::sh -c touch% /tmp/x' }, { client: LINK })).rejects.toThrow()
    expect(files.existsSync(worktrees)).toBe(false)
  })
})

describe("a place's record", () => {
  it('is read only for a place, and goes with the project when it is deleted', async () => {
    const info = (await rpc('places.make', spec, { client: LINK })) as ProjectInfo
    store.projects.addProject({ id: 'own', path: join(root, 'own'), name: 'own' })
    expect(store.projects.placeOf('own')).toBeUndefined()
    expect(store.projects.placeOf(info.id)).toEqual({ hubId: 'hub-1', projectId: 'p-hub' })
    await rpc('projects.delete', { projectId: info.id })
    expect(store.projects.placeOf(info.id)).toBeUndefined()
    expect(store.settings.appSetting(`place_of:${info.id}`)).toBeNull()
  })
})
