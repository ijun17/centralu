import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { centraluOutcome } from '../sessions/assistant-commands.test-helpers.js'
import { CapturingAdapter } from './reach/session-miniapps.test-helpers.js'
import { MANIFEST_FILE, MANIFEST_VERSION } from './rules/manifest.js'
import { PROJECT_MINIAPPS, plantMiniapp } from './runtime/test-helpers.js'
import { realOs } from '../os/real.js'
import { runGit } from '../dev-services/git-exec.js'

const { files, paths } = realOs()
const join = paths.path.join

let root: string
let store: Store
let mgr: TestHost
let miniapps: ReturnType<TestHost['appsModule']['runtime']>
const events: NormalizedEvent[] = []

const started = () =>
  mgr.appsModule.runtime({
    store,
    dataRoot: join(root, 'data'),
    push: (e) => events.push(e),
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    data: mgr.appsModule.sessions,
    views: { allowedOrigins: [], hostPort: () => null, call: async () => ({}) },
  })

beforeEach(() => {
  root = tempRoot('cc-roots-')
  const home = join(root, 'home')
  files.mkdirSync(home)
  files.mkdirSync(join(root, 'data'))
  store = new Store()
  store.settings.setAssistantTool('claude')
  const agents = new Map<ToolName, AgentAdapter>([['claude', new CapturingAdapter()]])
  mgr = testHost(store, agents, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.projects.creation.home.set(() => mgr.projects.projectsHome(process.platform, home, { USERPROFILE: home }))
  miniapps = started()
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  await miniapps.externalApps.dispose()
  await miniapps.views.dispose()
  store.close()
  await removeTree(root)
})

const rootManifest = (dir: string) =>
  files.writeFileSync(
    join(dir, MANIFEST_FILE),
    JSON.stringify({ manifestVersion: MANIFEST_VERSION, id: 'board', name: 'Board', version: '1.0.0', description: 'd', server: { command: 'node', args: ['server.mjs'] } }),
  )

describe('a project registered by any path is scanned for apps (#2879)', () => {
  it('a project the Assistant makes with create_project lists the root app written into it, with no other call', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const made = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'board' } })
    expect(made.isError).toBeFalsy()
    const project = store.projects.listProjects().find((p) => p.name === 'board')!
    rootManifest(project.path)
    const app = await eventually(() => miniapps.externalApps.list().find((a) => a.projectId === project.id))
    expect(app).toMatchObject({ appId: 'board', root: true })
  })

  it('a project an earlier build deleted leaves the "Used in" lists when the host starts', async () => {
    const { id } = await mgr.projects.creation.createProject('board')
    const board = { projectId: id, appId: 'board', root: true }
    miniapps.usedIn.write(board, [id, 'deleted-by-an-earlier-build'])
    await miniapps.externalApps.dispose()
    await miniapps.views.dispose()
    miniapps = started()
    expect(miniapps.usedIn.projectsOf(board)).toEqual([id])
  })

  it("a deleted project's apps are forgotten before its scope is dropped, as before the signal", async () => {
    const info = await mgr.projects.creation.createProject('board')
    rootManifest(info.path)
    await eventually(() => miniapps.externalApps.list().some((a) => a.projectId === info.id))
    const order: string[] = []
    vi.spyOn(miniapps.externalApps, 'forgetProject').mockImplementation(() => void order.push('forget'))
    vi.spyOn(miniapps.externalApps, 'refresh').mockImplementation(() => void order.push('refresh'))
    await mgr.projects.deletion.deleteProject(info.id)
    await eventually(() => order.includes('refresh'))
    expect(order).toEqual(['forget', 'refresh'])
  })
})

describe("a place's apps never run on the machine that holds it (#2932)", () => {
  const movable = (folder: string): boolean => {
    try {
      files.renameSync(folder, `${folder}-moved`)
    } catch {
      return false
    }
    files.renameSync(`${folder}-moved`, folder)
    return true
  }

  const placeWithApp = async (): Promise<{ id: string; clone: string }> => {
    const id = randomUUID()
    const clone = join(root, 'worktrees', 'places', id, 'board')
    plantMiniapp(join(clone, ...PROJECT_MINIAPPS), 'notes')
    rootManifest(clone)
    await runGit(clone, ['init', '-q'])
    files.writeFileSync(join(clone, '.git', 'info', 'exclude'), '/*\n')
    return { id, clone }
  }

  it('lists and watches the apps of a project of this machine, never those that came with a place', async () => {
    const project = await mgr.projects.creation.createProject('board')
    plantMiniapp(join(project.path, ...PROJECT_MINIAPPS), 'notes')
    const { id, clone } = await placeWithApp()
    store.projects.addPlace({ id, path: clone, name: 'board' }, { hub: { id: 'hub', name: 'Hub' }, project: { id: 'p', name: 'board' } })
    await eventually(() => miniapps.externalApps.list().some((a) => a.projectId === project.id))
    miniapps.externalApps.refresh()
    expect(miniapps.externalApps.list().map((a) => a.projectId)).toEqual([project.id])
    if (process.platform === 'win32') expect([movable(join(root, 'worktrees', 'places', id)), movable(paths.path.dirname(project.path))]).toEqual([true, false])
  })

  it('never runs the apps of a place an earlier build kept with no record, and removes it, clean, at the next start (#2837)', async () => {
    const { id, clone } = await placeWithApp()
    store.projects.addProject({ id, path: clone, name: 'board', trusted: true })
    miniapps.externalApps.refresh()
    expect(miniapps.externalApps.list()).toEqual([])
    await mgr.projects.deletion.settlePlaces([id])
    expect([files.existsSync(clone), store.projects.listProjects()]).toEqual([false, []])
  }, 30_000 * SLOW)
})
