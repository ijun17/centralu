import type { AdapterCapabilities, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, ExternalSessionSummary, InputObserver, InputReports, SessionHandle } from '../adapters/contract.js'
import { RETRY_NOTE } from '../adapters/input-receipts.js'

export class Handle implements SessionHandle {
  externalId: string | null = 'ext-1'
  constructor(
    readonly sessionId: string,
    readonly emit: EventSink,
    private readonly inputs?: InputReports,
  ) {}
  readonly sent: string[] = []
  stops = 0
  refuseSend = false
  sendTracked?: (text: string, observer?: InputObserver) => Promise<void>
  private pending: { fail(e: Error): void } | null = null
  send(text: string, opts?: { id?: string }) {
    if (this.refuseSend && text !== RETRY_NOTE) throw new Error('the tool refused the message')
    this.sent.push(text)
    if (opts?.id) this.inputs?.took([opts.id])
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  slowTake(begins = true): () => void {
    let take = () => {}
    this.sendTracked = (text) => {
      if (begins) this.send(text)
      else this.sent.push(text)
      return new Promise<void>((resolve, reject) => {
        take = resolve
        this.pending = { fail: reject }
      })
    }
    return () => take()
  }
  refuseHeld(e: Error) {
    this.pending?.fail(e)
    this.pending = null
  }
  respondApproval() {
    return true
  }
  interrupt() {
    this.stops++
    this.pending?.fail(new Error('The parent note was stopped before it finished'))
    this.pending = null
  }
  async dispose() {}
}

export class Adapter implements AgentAdapter {
  constructor(readonly tool: ToolName = 'claude') {}
  apiUrl?: () => string
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true, sleep: true,
  }
  created: Handle[] = []
  failCreate = false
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
    if (this.failCreate) throw new Error('the tool will not start')
    const h = new Handle(opts.sessionId, emit, opts.inputs)
    this.created.push(h)
    return h
  }
  get last() {
    return this.created.at(-1)!
  }
}
