import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AdapterCapabilities, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, ExternalSessionSummary, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import type { UpdateResumeFolder } from '../updates/updates.test-helpers.js'
import { memoryUpdateFolder } from '../updates/updates.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { testHost } from '../test-host.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Handle implements SessionHandle {
  externalId: string | null = 'ext-1'
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
    private readonly failSend = false,
  ) {}
  readonly sent: string[] = []
  attempts = 0
  send(text: string) {
    this.attempts++
    if (this.failSend) throw new Error('the tool takes no input')
    this.sent.push(text)
  }
  respondApproval() {
    return true
  }
  interrupt() {}
  async dispose() {}
}

class Adapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true, sleep: true,
  }
  created: Handle[] = []
  constructor(private readonly failSend = false) {}
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async listExternalSessions(): Promise<ExternalSessionSummary[]> {
    return [{ externalId: 'ext-1', title: 'x', updatedAt: Date.now() }]
  }
  launchSettingsFingerprint() {
    return 'v1'
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, opts, emit, this.failSend)
    this.created.push(h)
    return h
  }
  get last() {
    return this.created.at(-1)!
  }
}

let store: Store
let events: NormalizedEvent[]

beforeEach(() => {
  store = new Store()
  events = []
})

function host(updateResume: UpdateResumeFolder, failSend = false) {
  const adapter = new Adapter(failSend)
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: tmpdir(), updateResume })
  const session = (id: string) => mgr.table.listSessions().find((s) => s.id === id)!
  return { mgr, adapter, session, rpc: createRpcHandler(mgr, adapters) }
}

async function updateMidTurn() {
  const folder = memoryUpdateFolder()
  const a = host(folder)
  const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
  const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
  a.adapter.last.emit({ type: 'state_change', sessionId: s.id, state: 'working' })
  a.mgr.tenure.stopForUpdate()
  await a.mgr.tenure.disposeAll()
  const b = host(folder, true)
  await eventually(() => b.adapter.created.length > 0 && b.session(s.id).state === 'idle')
  return { b, id: s.id }
}

describe("a turn an update cut whose Continue cannot be sent (#1562 review)", () => {
  it('ends the turn as a quit does', async () => {
    const { b, id } = await updateMidTurn()
    expect(b.adapter.last.attempts).toBe(1)
    expect(b.session(id)).toMatchObject({ state: 'idle', live: true, interruption: { reason: 'quit' } })
    expect(events.some((e) => e.type === 'notice' && e.sessionId === id && /Centralu quit or restarted/.test(e.text))).toBe(true)
  })

})
