import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, SessionHandle } from '../adapters/contract.js'
import { Miniapps } from '../miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CapturingAdapter as BaseAdapter, FIXTURE_MINIAPP } from '../miniapps/reach/session-miniapps.test-helpers.js'
import { fixtureGit, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Handle implements SessionHandle {
  externalId = 'ext-1'
  constructor(readonly sessionId: string) {}
  send() {}
  interrupt() {}
  async dispose() {}
}

class CapturingAdapter extends BaseAdapter {
  protected override handle(opts: CreateSessionOpts) {
    return new Handle(opts.sessionId)
  }
}

let root = ''
let repo = ''
let store: Store
let rt: Miniapps
let adapter: CapturingAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>
let projectId = ''
let helperProject = ''

const servers = (o: CreateSessionOpts) => o.apps?.current().map((a) => a.server)
const create = (extra: Record<string, unknown> = {}) =>
  rpc('agents.createSession', { projectId, cwd: repo, tool: 'claude', ...extra }) as Promise<SessionInfo>

beforeEach(async () => {
  root = tempRoot('cc-apps-mgr-')
  repo = join(root, 'repo')
  const dataRoot = join(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(dataRoot)
  fixtureGit(root, ['init', '-q', '-b', 'main', repo])
  writeFileSync(join(repo, 'a.txt'), 'hello\n')
  fixtureGit(repo, ['add', '.'])
  fixtureGit(repo, ['commit', '-qm', 'init'])
  const app = { server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'attach'] } }
  plantMiniapp(join(repo, ...PROJECT_MINIAPPS), 'notes', app)
  plantMiniapp(join(root, 'own'), 'helper', app)

  store = new Store()
  store.settings.setAssistantTool('claude')
  adapter = new CapturingAdapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok', credential: 'ccs1-cred' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot, reservedIds: ['control'] })
  mgr.apps.attachRuntime(rt)
  store.projectRoots.onChanged(() => rt.refresh())
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
  projectId = (await trustedProject(rpc, repo)).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
  helperProject = (await trustedProject(rpc, join(root, 'own', 'helper'))).id
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  await removeTree(root)
})

describe('apps handed to a session by the sessions module (decision 4)', () => {
  it("an ordinary session receives its own project's external apps, and the built-in tools of the session role", async () => {
    await create()
    const o = adapter.last()
    expect(servers(o)).toEqual(['app-notes'])
    expect(o.centraluTools?.role).toBe('session')
    expect(o.centraluBridge).toEqual({ url: 'ws://127.0.0.1:5999', token: 'tok' })
    expect(o.hostAccess).toEqual({ url: 'ws://127.0.0.1:5999', credential: 'ccs1-cred' })
  })

  it('a worktree session starts in the worktree, but receives the project root\'s apps', async () => {
    const s = await create({ worktree: true })
    const o = adapter.last()
    expect(o.cwd).toBe(s.worktree?.path)
    expect(o.cwd).not.toBe(repo)
    expect(servers(o)).toEqual(['app-notes'])
  })

  it('an untrusted project starts no session, so no app reaches one (#2643)', async () => {
    await rpc('projects.setTrusted', { projectId, trusted: false })
    await expect(create()).rejects.toThrow('starting sessions is refused')
  })

  it('the Assistant receives no app it has not attached, and still receives the built-in tools', async () => {
    await mgr.assistantSlot.assistant()
    const o = adapter.last()
    expect(servers(o)).toEqual([])
    expect(o.centraluTools?.role).toBe('assistant')
  })

  it('attaches apps on resume too — a session whose process was swapped out does not lose its apps', async () => {
    const s = await create()
    adapter.seen = []
    await mgr.processes.restartSession(s.id)
    expect(adapter.seen).toHaveLength(1)
    expect(servers(adapter.last())).toEqual(['app-notes'])
  })
})

describe('miniapps.reach — whether a session can use an app\'s tools (#308)', () => {
  const reach = (sessionId: string, appId: string, pid: string | null) => rpc('miniapps.reach', { sessionId, appId, projectId: pid })

  it('answers from decision 4, and refuses a session that does not exist', async () => {
    const s = await create()
    expect(await reach(s.id, 'notes', projectId)).toEqual({ reachable: true })
    expect(await reach(s.id, 'helper', helperProject)).toEqual({ reachable: false, reason: 'other-project' })

    await rpc('projects.setTrusted', { projectId, trusted: false })
    expect(await reach(s.id, 'notes', projectId)).toEqual({ reachable: false, reason: 'untrusted' })

    await expect(reach('00000000-0000-4000-8000-000000000000', 'notes', projectId)).rejects.toThrow(/Session not found/)
  })
})
