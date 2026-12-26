import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Attachment, NormalizedEvent, ToolName } from '@cc/protocol'
import { withAttachmentPaths, type AgentAdapter, type CreateSessionOpts, type EventSink, type InputObserver, type SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { testHost, type TestHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import type { HostMail } from '../mail/port.js'
import { wireHostMail } from './host-mail.test-helpers.js'

export class CrossHandle implements SessionHandle {
  externalId: string | null = null
  sent: string[] = []
  interrupted = 0
  receipts: { resolve(): void; reject(e: Error): void }[] = []
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    private emit: EventSink,
  ) {}
  ids: (string | undefined)[] = []
  turnInputs?: () => readonly string[] | null
  queuedInputs?: () => number
  turnStartInputs?: () => readonly string[] | null
  origins: unknown[] = []
  quiet: string[] = []
  send(text: string, opts?: { id?: string; origin?: unknown; quiet?: boolean; attachments?: readonly Attachment[] }) {
    this.origins.push(opts?.origin)
    this.sent.push(withAttachmentPaths(text, opts?.attachments))
    this.ids.push(opts?.id)
    if (opts?.id) this.opts.inputs?.took([opts.id])
    if (opts?.quiet) {
      this.quiet.push(text)
      return
    }
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  acceptsAtOnce = false
  sendTracked(text: string, observer?: InputObserver, opts?: { origin?: unknown; id?: string }): Promise<void> {
    const done = new Promise<void>((resolve, reject) => this.receipts.push({
      resolve: () => { observer?.complete(); resolve() },
      reject: (e) => { observer?.fail(e); reject(e) },
    }))
    this.send(text, opts)
    if (this.acceptsAtOnce) observer?.accepted?.()
    return done
  }
  stoppedTasks: string[] = []
  async stopBackgroundTask(taskId: string): Promise<void> {
    this.stoppedTasks.push(taskId)
  }
  respondApproval() {
    return false
  }
  interrupt() {
    this.interrupted++
    for (const receipt of this.receipts.splice(0)) receipt.reject(new Error('Stopped'))
  }
  answer(text: string, completeInputs = true) {
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
    if (completeInputs) for (const receipt of this.receipts.splice(0)) receipt.resolve()
  }
  event(e: NormalizedEvent) {
    this.emit(e)
  }
  async dispose() {}
}

export class CrossAdapter implements AgentAdapter {
  descriptor: AgentAdapter['descriptor']
  constructor(readonly tool: ToolName = 'claude') {
    this.descriptor = { name: tool, label: tool === 'claude' ? 'Claude Code' : 'Codex', mark: 'C', install: 'x', login: 'x' }
  }
  capabilities = { approvals: true, contextUsage: 'exact' as const, resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false, midTurnInput: true }
  get quietInput(): boolean {
    return this.tool === 'claude'
  }
  handles = new Map<string, CrossHandle>()
  listModels?: () => Promise<import('@cc/protocol').ModelOption[]>
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new CrossHandle(opts.sessionId, opts, emit)
    this.handles.set(opts.sessionId, h)
    return h
  }
  async listSessions() {
    return []
  }
}

export type CrossWorld = {
  mgr: TestHost
  store: Store
  mail: HostMail
  events: NormalizedEvent[]
  adapters: Map<ToolName, CrossAdapter>
  caller: { id: string; name: string; path: string }
  target: { id: string; name: string; path: string }
  callerSession(): Promise<string>
  until(ok: () => boolean, ms?: number): Promise<void>
  dispose(): Promise<void>
}

export async function crossWorld(): Promise<CrossWorld> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-xproj-')))
  const callerPath = join(root, 'consumer')
  const targetPath = join(root, 'toolkit')
  mkdirSync(callerPath)
  mkdirSync(targetPath)
  const store = new Store()
  const events: NormalizedEvent[] = []
  const adapters = new Map<ToolName, CrossAdapter>([
    ['claude', new CrossAdapter('claude')],
    ['codex', new CrossAdapter('codex')],
  ])
  const mgr = testHost(store, adapters as unknown as Map<ToolName, AgentAdapter>, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  const mail = wireHostMail(mgr, store)
  const caller = await trustedProject(mgr, callerPath)
  const target = await trustedProject(mgr, targetPath)
  const until = async (ok: () => boolean, ms?: number) => {
    await eventually(ok, ms)
  }
  return {
    mgr,
    store,
    mail,
    events,
    adapters,
    caller: { id: caller.id, name: caller.name, path: callerPath },
    target: { id: target.id, name: target.name, path: targetPath },
    callerSession: async () => (await mgr.starts.createSession({ projectId: caller.id, cwd: callerPath, tool: 'claude', permissionPreset: 'ask' })).id,
    until,
    dispose: async () => {
      await mgr.tenure.disposeAll()
      store.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

export function giveTask(mgr: TestHost, callerId: string, childId: string, text: string): string {
  const r = mgr.mail.view.mailTask(callerId, mgr.table.sessionInfo(childId)!, text)
  if ('error' in r) throw new Error(r.error)
  return r.messageId
}
