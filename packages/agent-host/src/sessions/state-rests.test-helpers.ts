import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { AdapterCapabilities, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { hostBusy } from '../idle.js'
import { HostSessionManager } from '../host-session-manager.js'
import { trustedProject } from './trusted-project.test-helpers.js'

/*
 * The whole host the tests of a session at rest run (#428): a fake claude whose turns, cards and late tool results the
 * test drives. Here and in sessions/cards/state-rests.test.ts.
 */

class Handle implements SessionHandle {
  externalId: string
  /** A background agent's card still open: closing the process releases it, as claude's `releaseAgents` does */
  backgroundCall: string | null = null
  /** A tool that does not announce its turn: the first thing it says is a card */
  quiet = false
  constructor(
    readonly sessionId: string,
    readonly emit: EventSink,
    readonly opts: CreateSessionOpts,
  ) {
    this.externalId = `ext-${sessionId}`
  }
  ev(e: Record<string, unknown> & { type: NormalizedEvent['type'] }) {
    this.emit({ sessionId: this.sessionId, ...e } as NormalizedEvent)
  }
  send() {
    if (!this.quiet) this.ev({ type: 'state_change', state: 'working' })
  }
  turn() {
    this.ev({ type: 'state_change', state: 'working' })
    this.ev({ type: 'message_delta', role: 'assistant', text: 'done' })
    this.ev({ type: 'turn_complete' })
  }
  respondApproval(requestId: string) {
    this.ev({ type: 'approval_resolved', requestId, decision: 'allow' })
    return true
  }
  answerQuestion(requestId: string) {
    this.ev({ type: 'question_resolved', requestId })
    return true
  }
  interrupt() {}
  async dispose() {
    if (this.backgroundCall) this.ev({ type: 'tool_result', callId: this.backgroundCall, ok: false, summary: 'The session closed before this agent reported back' })
  }
}

class Adapter implements AgentAdapter {
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true,
  }
  handles = new Map<string, Handle>()
  readonly tool: ToolName = 'claude'
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, emit, opts)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

export let store: Store
export let root: string
export let events: NormalizedEvent[]
const hosts: HostSessionManager[] = []

/** Each test gets a store and a folder of its own, and every host it started is closed after it */
export function useRestHosts(): void {
  beforeEach(() => {
    store = new Store()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-state-rests-')))
    events = []
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const mgr of hosts.splice(0)) await mgr.tenure.disposeAll()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
}

export function host() {
  const claude = new Adapter()
  const mgr = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', claude]]), (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.prLookup = async () => null
  hosts.push(mgr)
  return { mgr, claude }
}

export async function session() {
  const a = host()
  const project = await trustedProject(a.mgr, root)
  const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask' })
  const h = a.claude.handles.get(s.id)!
  const info = () => a.mgr.table.listSessions().find((x) => x.id === s.id)!
  const busy = () => hostBusy({ sessions: a.mgr.table.listSessions(), terminals: 0, commandRuns: 0 })
  return { ...a, s, h, info, busy }
}
