import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { ExternalApps, appTemplateDir } from '../apps/apps.test-helpers.js'
import { scaffoldApp } from '../apps/external/app-template.test-helpers.js'
import { fixtureGit, namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CapturingAdapter } from '../apps/session-apps.test-helpers.js'

/**
 * A session tries out the apps it edits (M4 C-3): a project's session gets the project's apps and checks the app in its
 * folder; a session whose folder holds no app checks none. The store, trust, runtime and template are all real; only the
 * adapter is fake.
 */

class Handle implements SessionHandle {
  // A different conversation per session — if it were the same, resuming would be blocked with "another session already holds that conversation"
  readonly externalId: string
  /** The words sent to this session's agent — empty if nobody sent anything */
  readonly sent: string[] = []
  constructor(readonly sessionId: string) {
    this.externalId = `ext-${sessionId}`
  }
  send(text: string) {
    this.sent.push(text)
  }
  respondApproval() {
    return false
  }
  interrupt() {}
  async dispose() {}
}

class FakeAdapter extends CapturingAdapter {
  override descriptor = { name: 'x', label: 'X', mark: 'X', install: 'x', login: 'x' }
  /** The event sink received per session — the test emits turns in place of the tool */
  sinks = new Map<string, EventSink>()
  handles = new Map<string, Handle>()
  fail = false
  override async createSession(opts: CreateSessionOpts, emit: EventSink) {
    if (this.fail) throw new Error(`${this.tool} is not logged in`)
    return super.createSession(opts, emit)
  }
  protected override handle(opts: CreateSessionOpts, emit: EventSink) {
    this.sinks.set(opts.sessionId, emit)
    const h = new Handle(opts.sessionId)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

let root = ''
let repo = ''
let dataRoot = ''
let appsFolder = ''
let store: Store
let rt: ExternalApps
let claude: FakeAdapter
let codex: FakeAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>
let projectId = ''

beforeEach(async () => {
  root = tempRoot('cc-app-check-')
  repo = namedFolder(root, 'repo')
  dataRoot = namedFolder(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  fixtureGit(repo, ['init', '-q', '-b', 'main'])
  appsFolder = namedFolder(namedFolder(repo, '.centralu'), 'apps')
  store = new Store()
  claude = new FakeAdapter('claude')
  codex = new FakeAdapter('codex')
  const adapters = new Map<ToolName, AgentAdapter>([
    ['claude', claude],
    ['codex', codex],
  ])
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: namedFolder(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  rt = new ExternalApps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    timing: { reloadQuietMs: 300 },
  })
  rt.refresh()
  mgr.apps.attachRuntime(rt)
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
  projectId = ((await rpc('projects.add', { path: repo })) as { id: string }).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  await removeTree(root)
})

/** A runnable app from the template in this test's project */
function projectApp(id: string): void {
  scaffoldApp(appTemplateDir(), `${appsFolder}/${id}`, { id, name: id, description: `${id} app` })
  rt.refresh()
}

describe('a session tries out the apps it edits (C-3)', () => {
  const servers = (o: CreateSessionOpts) => o.apps?.current().map((a) => a.server)

  it("a project's session: the project's apps attach, and it has every session's tools, its apps reached through `app`", async () => {
    projectApp('notes')
    projectApp('other')
    const worker = (await rpc('agents.createSession', { projectId, cwd: repo, tool: 'claude' })) as SessionInfo
    const o = claude.last()
    expect(servers(o)).toEqual(['app-notes', 'app-other'])
    expect(o.centraluTools?.role).toBe('session')
    expect(mgr.tools.roleOf(worker.id)).toBe('session')
    // The list the bridge (Codex) asks for is the same role's (#2231)
    const tools = (await rpc('assistant.tools', { sessionId: worker.id })) as { name: string }[]
    expect(tools.map((t) => t.name)).toEqual(['mail', 'sessions', 'app'])
  })

  it('app check restarts an app in the folder, by default when it is the only one or by name, and refuses one outside it; the Assistant, whose folder holds none, checks none', async () => {
    projectApp('notes')
    const worker = (await rpc('agents.createSession', { projectId, cwd: repo, tool: 'claude' })) as SessionInfo
    for (const args of [{ app: 'notes' }, {}]) {
      const r = await mgr.assistantSlot.runCentraluTool(worker.id, 'app', { action: 'check', args })
      expect(r.isError).toBeFalsy()
      expect(r.text).toMatch(/^Restarted "notes" from the current files\. No problems\./)
    }
    const other = await mgr.assistantSlot.runCentraluTool(worker.id, 'app', { action: 'check', args: { app: 'project-board' } })
    expect(other).toEqual({
      isError: true,
      text: 'Not restarted: "project-board" is not in your folder. You can check only apps you can edit.\nInstead: ask a session in its project.',
    })
    // The bridge (Codex) path goes through the same door
    const viaBridge = (await rpc('assistant.tool', { sessionId: worker.id, name: 'app', args: { action: 'check' } })) as { text: string }
    expect(viaBridge.text).toMatch(/^Restarted "notes" from the current files\. No problems\./)
    // Two in the folder and none named (#2790): refused with their ids, not as if there were none; named, it is checked
    projectApp('todo')
    const two = await mgr.assistantSlot.runCentraluTool(worker.id, 'app', { action: 'check', args: {} })
    expect(two).toEqual({ isError: true, text: 'Not restarted: 2 apps are in your folder ("notes", "todo"). Name the one to check: app(action="check", args={app: "notes"}).' })
    expect((await mgr.assistantSlot.runCentraluTool(worker.id, 'app', { action: 'check', args: { app: 'todo' } })).text).toMatch(/^Restarted "todo"/)
    const orch = await mgr.assistantSlot.assistant()
    for (const args of [{ app: 'notes' }, {}]) {
      const refused = await mgr.assistantSlot.runCentraluTool(orch.id, 'app', { action: 'check', args })
      expect(refused.isError).toBe(true)
      expect(refused.text).toMatch(/^Not restarted: /)
    }
  })
})
