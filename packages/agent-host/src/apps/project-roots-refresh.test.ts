import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { centraluOutcome } from '../sessions/assistant-commands.test-helpers.js'
import { CapturingAdapter } from './session-apps.test-helpers.js'
import { MANIFEST_FILE, MANIFEST_VERSION } from './external/manifest.js'
import { realOs } from '../os/real.js'

const { files, paths } = realOs()
const join = paths.path.join

let root: string
let store: Store
let mgr: TestHost
let apps: ReturnType<TestHost['appsModule']['runtime']>
const events: NormalizedEvent[] = []

beforeEach(() => {
  root = tempRoot('cc-roots-')
  const home = join(root, 'home')
  const dataRoot = join(root, 'data')
  files.mkdirSync(home)
  files.mkdirSync(dataRoot)
  store = new Store()
  const agents = new Map<ToolName, AgentAdapter>([['claude', new CapturingAdapter()]])
  mgr = testHost(store, agents, (e) => events.push(e))
  mgr.projects.creation.home.set(() => mgr.projects.projectsHome(process.platform, home, { USERPROFILE: home }))
  apps = mgr.appsModule.runtime({
    store,
    dataRoot,
    push: (e) => events.push(e),
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    views: { secret: 'secret', allowedOrigins: [], hostPort: () => null, call: async () => ({}) },
  })
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  await apps.externalApps.dispose()
  await apps.views.dispose()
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
    const app = await eventually(() => apps.externalApps.list().find((a) => a.projectId === project.id))
    expect(app).toMatchObject({ appId: 'board', root: true })
  })

  it("a deleted project's apps are forgotten before its scope is dropped, as before the signal", async () => {
    const info = await mgr.projects.creation.createProject('board')
    rootManifest(info.path)
    await eventually(() => apps.externalApps.list().some((a) => a.projectId === info.id))
    const order: string[] = []
    vi.spyOn(apps.externalApps, 'forgetProject').mockImplementation(() => void order.push('forget'))
    vi.spyOn(apps.externalApps, 'refresh').mockImplementation(() => void order.push('refresh'))
    await mgr.projects.deletion.deleteProject(info.id)
    await eventually(() => order.includes('refresh'))
    expect(order).toEqual(['forget', 'refresh'])
  })
})
