import { afterEach } from 'vitest'
import { sessionLiveDefaults, type AdapterCapabilities, type ApprovalDecision, type Attachment, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import { withAttachmentPaths, type AgentAdapter, type CreateSessionOpts, type EventSink, type InputOrigin, type InputReports, type SessionToolCalls, type SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { testHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'

export class FakeHandle implements SessionHandle {
  externalId: string | null = 'ext-1'
  sent: string[] = []
  origins: (InputOrigin | undefined)[] = []
  byPerson: boolean[] = []
  aheads: (string | undefined)[] = []
  compacts: boolean[] = []
  approvals: { requestId: string; decision: ApprovalDecision }[] = []
  nudges: string[] = []
  takesNudges = true
  disposed = false
  queuedInputs?: () => number
  constructor(readonly sessionId: string, private emit: EventSink, private readonly inputs?: InputReports) {}
  send(text: string, opts?: { origin?: InputOrigin; byPerson?: true; id?: string; ahead?: string; compact?: boolean; attachments?: readonly Attachment[] }) {
    this.sent.push(withAttachmentPaths(text, opts?.attachments))
    this.origins.push(opts?.origin)
    this.byPerson.push(opts?.byPerson === true)
    if (opts?.id) this.inputs?.took([opts.id])
    this.aheads.push(opts?.ahead)
    this.compacts.push(!!opts?.compact)
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text: `echo:${text}` })
  }
  nudge(text: string): boolean {
    if (!this.takesNudges) return false
    this.nudges.push(text)
    return true
  }
  approvalsLost = false
  dropApprovals() { this.approvalsLost = true }
  respondApproval(requestId: string, decision: ApprovalDecision): boolean {
    if (this.approvalsLost) return false
    this.approvals.push({ requestId, decision })
    this.emit({ type: 'approval_resolved', sessionId: this.sessionId, requestId, decision })
    return true
  }
  interrupt() {}
  emitTouched(paths: string[]) { this.emit({ type: 'files_touched', sessionId: this.sessionId, paths }) }
  finishTurn() { this.emit({ type: 'turn_complete', sessionId: this.sessionId }) }
  emitDelta(text: string) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
  }
  emitEvent(e: NormalizedEvent) {
    this.emit(e)
  }
  emitToolCall(tool: string, title: string) {
    this.emit({
      type: 'tool_call',
      sessionId: this.sessionId,
      callId: `c-${title.length}`,
      summary: { tool, title, paths: [] },
    })
  }
  emitToolRecord(callId: string, title: string, input: unknown, output: string) {
    this.emit({ type: 'tool_call', sessionId: this.sessionId, callId, summary: { tool: 'Bash', title, paths: [] }, input })
    this.emit({ type: 'tool_result', sessionId: this.sessionId, callId, ok: true, summary: output.slice(0, 300), output })
  }
  emitContext(used: number, window: number, model?: string, compactAt?: number, capped = false) {
    this.emit({ type: 'context_update', sessionId: this.sessionId, used, window, exactness: 'exact', ...(model ? { model } : {}), ...(compactAt ? { compactAt } : {}), ...(capped ? { capped } : {}) })
  }
  emitError(message: string) {
    this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'internal', message, retryable: true } })
  }
  emitApproval(requestId: string) {
    this.emit({
      type: 'approval_request',
      sessionId: this.sessionId,
      requestId,
      detail: { kind: 'command', command: 'rm -rf node_modules', cwd: '/tmp' },
    })
  }
  async dispose() { this.disposed = true }
}

export class FakeAdapter implements AgentAdapter {
  tool: ToolName = 'claude'
  descriptor: AgentAdapter['descriptor'] = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'npm i -g x', login: 'x login' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: ['image'], verbosities: [], exclusiveWriter: false, backgroundTasks: true,
  }
  launchFingerprint = 'v1'
  contextAtRequest = false
  compactCommand: AgentAdapter['compactCommand']
  launchSettingsFingerprint(settings: import('../adapters/contract.js').LaunchSettings) {
    return `${this.launchFingerprint}:${settings.cwd}:${settings.permissionPreset}:${settings.projectTrusted ? 'trusted' : 'untrusted'}`
  }
  last: FakeHandle | null = null
  lastCentraluTools: SessionToolCalls | undefined
  private handles = new Map<string, FakeHandle>()
  handleOf(id: string) { return this.handles.get(id) }
  failCreate: string | Error | null = null
  hangCreate = false
  lateHandle: FakeHandle | null = null
  resolveLate: (() => void) | null = null
  async detect() { return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' } }
  lastCwd: string | null = null
  lastOpts: CreateSessionOpts | null = null
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    this.lastOpts = opts
    if (this.failCreate) throw typeof this.failCreate === 'string' ? new Error(this.failCreate) : this.failCreate
    if (this.hangCreate) {
      await new Promise<void>((r) => (this.resolveLate = r))
      const h = new FakeHandle(opts.sessionId, emit, opts.inputs)
      this.lateHandle = h
      return h
    }
    this.lastCwd = opts.cwd
    this.lastOpts = opts
    this.lastCentraluTools = opts.centraluTools
    this.last = new FakeHandle(opts.sessionId, emit, opts.inputs)
    this.handles.set(opts.sessionId, this.last)
    this.last.externalId = opts.resumeExternalId ?? `ext-${[...this.handles.keys()].indexOf(opts.sessionId) + 1}`
    return this.last
  }
}

export class CwdFiledAdapter extends FakeAdapter {
  filedAt = new Map<string, string>()
  toolHistory: { role: 'user' | 'assistant'; text: string }[] = []
  readFrom: string[] = []
  override async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = await super.createSession(opts, emit)
    if (h.externalId && !this.filedAt.has(h.externalId)) this.filedAt.set(h.externalId, opts.cwd)
    return h
  }
  async readExternalHistory(externalId: string, cwd: string) {
    this.readFrom.push(cwd)
    return this.filedAt.get(externalId) === cwd ? this.toolHistory : []
  }
}

export function managerWorld(opts: Parameters<typeof testHost>[4] = {}) {
  const store = new Store()
  const adapter = new FakeAdapter()
  const events: NormalizedEvent[] = []
  const codexAdapter = new FakeAdapter()
  ;(codexAdapter as { tool: ToolName }).tool = 'codex'
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter], ['codex', codexAdapter]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, opts)
  const rpc = createRpcHandler(mgr, adapters)
  return { store, adapter, codexAdapter, adapters, mgr, events, rpc }
}

export function projectDirs(): (prefix: string) => string {
  const dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTree(d)
  })
  return (prefix: string) => {
    const d = tempRoot(prefix)
    dirs.push(d)
    return d
  }
}

export const wtRow = (id: string, projectId: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
  id, projectId, kind: 'worker', tool: 'claude', externalId: null, name: id,
  autoNamed: true, state: 'idle', lastSeq: 0,
  createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null,
  serviceTier: null, permissionPreset: 'ask', importedFrom: null,
  worktree: { path: `/tmp/wt/${id}`, branch: `centralu/${id}` }, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
  ...sessionLiveDefaults(), ...over,
})
