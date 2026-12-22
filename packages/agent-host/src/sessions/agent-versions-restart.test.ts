import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AdapterCapabilities, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { AgentVersionService } from '../updates/updates.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Handle implements SessionHandle {
  externalId: string | null = 'ext-1'
  disposed = false
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
    version: string | null,
  ) {
    if (version) emit({ type: 'agent_version', sessionId, version })
  }
  send() {}
  respondApproval() {
    return true
  }
  interrupt() {}
  async dispose() {
    this.disposed = true
  }
}

class Adapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true,
  }
  cli = '2.1.282'
  reportsOnOpen: boolean | string = true
  created: Handle[] = []
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async installedVersion() {
    return this.cli
  }
  async listExternalSessions() {
    return [{ externalId: 'ext-1', title: 'x', updatedAt: Date.now() }]
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, opts, emit, this.reportsOnOpen === true ? this.cli : this.reportsOnOpen || null)
    this.created.push(h)
    return h
  }
}

let store: Store

beforeEach(() => {
  store = new Store()
})

afterEach(() => {
  store.close()
})

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(ok()).toBe(true)
}

function host(adapter: Adapter, updateEnded = async () => false) {
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  const events: NormalizedEvent[] = []
  const ref: { svc?: AgentVersionService } = {}
  const mgr = testHost(
    store,
    adapters,
    (e) => {
      events.push(e)
      ref.svc?.observe(e)
    },
    undefined,
    { worktreeRoot: tmpdir() },
  )
  const svc = new AgentVersionService({
    tools: () => [{ tool: 'claude', installedVersion: () => adapter.installedVersion() }],
    sessions: mgr.table,
    processes: mgr.processes,
    notes: mgr.sessionSettings,
    publish: () => {},
    updateEnded,
    quietMs: 0,
  })
  ref.svc = svc
  mgr.late.versions.set(svc)
  return { mgr, svc, events, rpc: createRpcHandler(mgr, adapters, { agentVersions: svc }) }
}

describe('moving a session to a newly installed CLI (#297)', () => {
  it('leaves a session alone while its background work runs, and moves it once the work ends', async () => {
    const adapter = new Adapter()
    const a = host(adapter)
    await a.svc.check(true)
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    const agent = adapter.created.at(-1)!
    agent.emit({ type: 'background_tasks', sessionId: s.id, live: [{ id: 't1', kind: 'shell', description: 'sleep 100', status: 'running' }] })
    adapter.cli = '2.1.290'
    await a.svc.check(true)
    expect(await a.svc.applyNow()).toEqual({ restarted: [], busy: [s.id] })
    expect(agent.disposed).toBe(false)
    expect(adapter.created).toHaveLength(1)

    agent.emit({ type: 'background_tasks', sessionId: s.id, live: [], ended: [{ id: 't1', kind: 'shell', description: 'sleep 100', status: 'completed' }] })
    await until(() => adapter.created.length === 2)
    expect(agent.disposed).toBe(true)
    await until(() => a.mgr.table.listSessions().find((x) => x.id === s.id)!.agentVersion === '2.1.290')
  })

  it('tells the window the new version when an idle restart moves a session whose CLI reports its version only with a turn', async () => {
    const adapter = new Adapter()
    adapter.reportsOnOpen = false
    const a = host(adapter)
    await a.svc.check(true)
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    adapter.cli = '2.1.290'
    await a.svc.check(true)
    const before = a.events.length
    expect(await a.svc.applyNow()).toEqual({ restarted: [s.id], busy: [] })
    expect(a.events.slice(before)).toContainEqual({ type: 'agent_version', sessionId: s.id, version: '2.1.290' })
  })

  it('keeps the version a restarted CLI reports as it opens, even when it is not the installed one', async () => {
    const adapter = new Adapter()
    const a = host(adapter)
    a.svc.setAutoApply(false)
    await a.svc.check(true)
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    adapter.cli = '2.1.290'
    adapter.reportsOnOpen = '2.1.282'
    await a.svc.check(true)
    expect(await a.svc.applyNow()).toEqual({ restarted: [s.id], busy: [] })
    expect(a.mgr.table.listSessions().find((x) => x.id === s.id)!.agentVersion).toBe('2.1.282')
    expect(a.events.filter((e) => e.type === 'agent_version' && e.sessionId === s.id).at(-1)).toMatchObject({ version: '2.1.282' })
  })
})

describe('a session start while its CLI is being updated (#2985)', () => {
  async function updating() {
    const adapter = new Adapter()
    adapter.reportsOnOpen = false
    let running: Promise<boolean> | null = null
    let waiting = 0
    const a = host(adapter, async () => {
      if (!running) return false
      waiting++
      return running
    })
    a.svc.setAutoApply(false)
    await a.svc.check(true)
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const create = () => a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' }) as Promise<{ id: string }>
    const begin = () => {
      let resolve = (_ran: boolean) => {}
      running = new Promise((r) => (resolve = r))
      adapter.detect = async () => ({ tool: 'claude', installed: adapter.cli === '2.1.290', loggedIn: true, detail: 'not found' })
      return () => {
        adapter.cli = '2.1.290'
        running = null
        resolve(true)
      }
    }
    return { ...a, adapter, create, begin, waits: () => waiting > 0 }
  }

  it.each(['a new session', 'one that wakes', 'an agent another session starts'])('%s waits, then runs the new version', async (which) => {
    const a = await updating()
    const first = await a.create()
    if (which === 'one that wakes') expect(await a.mgr.processes.sleepSession(first.id)).toBe(true)
    const before = a.adapter.created.length
    const end = a.begin()
    const start =
      which === 'a new session' ? a.create()
      : which === 'one that wakes' ? a.mgr.processes.resumeSession(first.id)
      : a.mgr.children.start(first.id, { task: 'look around' })
    await until(a.waits)
    expect(a.adapter.created).toHaveLength(before)
    end()
    await start
    expect(a.adapter.created).toHaveLength(before + 1)
    expect(a.adapter.created.at(-1)!.opts.agentVersion).toBe('2.1.290')
  })
})
