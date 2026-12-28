import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Miniapps, miniappTemplateDir } from '../miniapps/miniapps.test-helpers.js'
import { scaffoldMiniapp } from '../miniapps/runtime/miniapp-template.test-helpers.js'
import { fixtureGit, namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CapturingAdapter } from '../miniapps/reach/session-miniapps.test-helpers.js'

class Handle implements SessionHandle {
  readonly externalId: string
  readonly sent: string[] = []
  constructor(readonly sessionId: string) {
    this.externalId = `ext-${sessionId}`
  }
  send(text: string) {
    this.sent.push(text)
  }
  interrupt() {}
  async dispose() {}
}

class FakeAdapter extends CapturingAdapter {
  override descriptor = { name: 'x', label: 'X', mark: 'X', install: 'x', login: 'x' }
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
let rt: Miniapps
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
  store.settings.setAssistantTool('claude')
  claude = new FakeAdapter('claude')
  codex = new FakeAdapter('codex')
  const adapters = new Map<ToolName, AgentAdapter>([
    ['claude', claude],
    ['codex', codex],
  ])
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: namedFolder(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  rt = new Miniapps({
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

function projectApp(id: string): void {
  scaffoldMiniapp(miniappTemplateDir(), `${appsFolder}/${id}`, { id, name: id, description: `${id} mini app` })
  rt.refresh()
}

describe('a session tries out the apps it edits', () => {
  const servers = (o: CreateSessionOpts) => o.apps?.current().map((a) => a.server)

  it("a project's session: the project's apps attach, and it has every session's tools, its apps reached through `app`", async () => {
    projectApp('notes')
    projectApp('other')
    const worker = (await rpc('agents.createSession', { projectId, cwd: repo, tool: 'claude' })) as SessionInfo
    const o = claude.last()
    expect(servers(o)).toEqual(['app-notes', 'app-other'])
    expect(o.centraluTools?.role).toBe('session')
    expect(mgr.tools.roleOf(worker.id)).toBe('session')
    const tools = (await rpc('assistant.tools', { sessionId: worker.id })) as { name: string }[]
    expect(tools.map((t) => t.name)).toEqual(['mail', 'sessions', 'miniapp'])
  })

  it('app check restarts an app in the folder, by default when it is the only one or by name, and refuses one outside it; the Assistant, whose folder holds none, checks none', async () => {
    projectApp('notes')
    const worker = (await rpc('agents.createSession', { projectId, cwd: repo, tool: 'claude' })) as SessionInfo
    for (const args of [{ miniapp: 'notes' }, {}]) {
      const r = await mgr.assistantSlot.runCentraluTool(worker.id, 'miniapp', { action: 'check', args })
      expect(r.isError).toBeFalsy()
      expect(r.text).toMatch(/^Restarted "notes" from the current files\. No problems\./)
    }
    const other = await mgr.assistantSlot.runCentraluTool(worker.id, 'miniapp', { action: 'check', args: { miniapp: 'project-board' } })
    expect(other).toEqual({
      isError: true,
      text: 'Not restarted: "project-board" is not in your folder. You can check only Centralu mini apps you can edit.\nInstead: ask a session in its project.',
    })
    const viaBridge = (await rpc('assistant.tool', { sessionId: worker.id, name: 'miniapp', args: { action: 'check' } })) as { text: string }
    expect(viaBridge.text).toMatch(/^Restarted "notes" from the current files\. No problems\./)
    projectApp('todo')
    const two = await mgr.assistantSlot.runCentraluTool(worker.id, 'miniapp', { action: 'check', args: {} })
    expect(two).toEqual({ isError: true, text: 'Not restarted: 2 Centralu mini apps are in your folder ("notes", "todo"). Name the one to check: miniapp(action="check", args={miniapp: "notes"}).' })
    expect((await mgr.assistantSlot.runCentraluTool(worker.id, 'miniapp', { action: 'check', args: { miniapp: 'todo' } })).text).toMatch(/^Restarted "todo"/)
    const orch = await mgr.assistantSlot.assistant()
    for (const args of [{ miniapp: 'notes' }, {}]) {
      const refused = await mgr.assistantSlot.runCentraluTool(orch.id, 'miniapp', { action: 'check', args })
      expect(refused.isError).toBe(true)
      expect(refused.text).toMatch(/^Not restarted: /)
    }
  })
})
