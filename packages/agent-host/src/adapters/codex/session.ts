import { hostAccessEnv, withAttachmentPaths } from '../contract.js'
import type { InputObserver, InputOrigin } from '../contract.js'
import { endsStreamRow, streamRowKind, type ApprovalDecision, type ApprovalScope, type Attachment } from '@cc/protocol'
import { toolCommand } from '../../tool-launch.js'
import type { CreateSessionOpts, EventSink, SessionHandle } from '../contract.js'
import { CodexClient } from './client.js'
import { imageEventFromDisk } from '../images.js'
import { launchedThreads } from './child-tracker.js'
import { CODEX_KNOWN_NOTIFICATIONS } from './known-notifications.js'
import { CompactionMarks, goalFromCodex, normalizeNotification } from './normalize.js'
import { ReasoningParts } from './reasoning-parts.js'
import { StreamedMessages } from './streamed-messages.js'
import { turnError } from './model-rejected.js'
import { reconcileOpenedThread, threadSettingsChanged, threadSettingsOf, type CodexThreadSettings } from './thread-settings.js'
import { CodexRequestInputs } from './token-readings.js'
import { UnmappedTypes } from '../unmapped.js'
import { RetryActivity } from '../retry-activity.js'
import { personsWords, undeliveredText } from '../session-kit.js'
import { sandboxConfig, type SandboxGit } from './sandbox.js'
import { withStderrTail } from '../../kernel/stream-text.js'
import { CodexRequests } from './server-requests.js'
import { CodexServers } from './thread-servers.js'
import { CodexChildThreads } from './child-threads.js'
import { CodexSlashCommands } from './slash-commands.js'
import { threadIdOf, turnIdOf } from './turn-reads.js'
import { initializeAppServer, resumeFailure, resumeThreadParams, startThreadParams } from './thread-open.js'
import { watchBackgroundResume } from './background-resume.js'
import { keepAttachedAppMarks } from '../tool-titles.js'
import { MidTurnLedger } from '../core/mid-turn-ledger.js'
import type { MidTurnInput } from '../core/seam.js'

export const LAZY_RESUME_WAIT_MS = 3_000
export class CodexSession implements SessionHandle {
  readonly sessionId: string
  externalId: string | null = null

  private client: CodexClient
  private threadId: string | null = null
  private readonly ledger: MidTurnLedger
  private inputGroups = new Map<string, MidTurnInput[]>()
  private openingTurn: string | null = null
  private startInputs: readonly string[] | null = null
  private compactTurn = false
  private readonly retry: RetryActivity
  private readonly unmapped: UnmappedTypes
  private readonly slashCommands: CodexSlashCommands
  private readonly childThreads: CodexChildThreads
  private readonly compactions = new CompactionMarks()
  private readonly requests = new CodexRequestInputs()
  private shown: { model: string | null; effort: string | null } | null = null
  private threadSettings: CodexThreadSettings | null = null
  private readonly threadServers: CodexServers
  private readonly serverRequests: CodexRequests
  readonly ready: Promise<void>

  private readonly reasoningParts = new ReasoningParts()
  private readonly streamedMessages = new StreamedMessages()

  constructor(
    private opts: CreateSessionOpts,
    private emit: EventSink,
    private readonly git: SandboxGit,
  ) {
    this.sessionId = opts.sessionId
    const sink = emit
    this.emit = (e) => {
      if (endsStreamRow(e) || streamRowKind(e) === 'text') this.reasoningParts.reset()
      sink(keepAttachedAppMarks(e, () => (opts.apps?.current() ?? []).map((a) => a.server)))
    }
    this.unmapped = new UnmappedTypes('codex', opts.sessionId, CODEX_KNOWN_NOTIFICATIONS)
    this.retry = new RetryActivity(opts.sessionId)
    this.slashCommands = new CodexSlashCommands({
      sessionId: opts.sessionId,
      emit: (e) => this.emit(e),
      request: (method, params) => this.client.request(method, params),
      threadId: () => this.threadId,
    })
    this.childThreads = new CodexChildThreads({ sessionId: opts.sessionId, emit: (e) => this.emit(e) })
    this.threadServers = new CodexServers({
      sessionId: opts.sessionId,
      opts,
      request: (method, params) => this.client.request(method, params),
    })
    this.serverRequests = new CodexRequests({
      sessionId: opts.sessionId,
      emit: (e) => this.emit(e),
      respond: (id, result) => this.client.respond(id, result),
      threadId: () => this.threadId,
      ownServer: () => this.threadServers.ownServer,
    })
    this.client = new CodexClient(
      {
        onNotification: (n) => this.onNotification(n),
        onServerRequest: (r) => this.serverRequests.onServerRequest(r),
        onExit: (code, expected) => this.ledger.exited(expected, withStderrTail(`codex app-server exited (code ${code ?? 'null'})`, this.client)),
      },
      {
        cwd: opts.cwd,
        command: toolCommand('codex'),
        sessionId: opts.sessionId,
        ...(opts.spawn ? { spawn: opts.spawn } : {}),
        env: hostAccessEnv(opts.hostAccess),
      },
    )
    this.ledger = new MidTurnLedger(opts.sessionId, this.emit, {
      label: 'Codex',
      open: () => this.start(),
      hasConversation: () => this.threadId !== null,
      write: (inputs, queued) => this.write(inputs, queued),
      refusal: (err) => turnError(err.message),
      interrupt: (turnId) => this.client.request('turn/interrupt', { threadId: this.threadId, turnId }),
      releaseCards: () => this.releaseCards(),
      connectionEnded: () => {
        this.inputGroups.clear()
        for (const e of this.childThreads.children.release('Ended with the session process')) this.emit(e)
      },
      close: () => this.close(),
    })
    this.ready = this.ledger.ready
  }

  private opened: { model: string | null; effort: string | null } | null = null
  private openedTaken = false

  private adoptOpened(settings: { model: string | null; effort: string | null }): void {
    if (!this.openedTaken) {
      this.opened = settings
      return
    }
    this.emit({
      type: 'settings_changed',
      sessionId: this.sessionId,
      model: settings.model,
      effort: settings.effort,
      verbosity: this.opts.verbosity ?? null,
      serviceTier: this.opts.serviceTier ?? null,
      by: 'tool',
    })
  }

  takeOpenedSettings(): { model: string | null; effort: string | null } | null {
    this.openedTaken = true
    const settings = this.opened
    this.opened = null
    return settings
  }

  private async start(): Promise<void> {
    await initializeAppServer(this.client, this.sessionId, (e) => this.emit(e))

    const workspaceConfig = await sandboxConfig(this.opts.cwd, () => this.threadServers.personsConfig(), this.git)
    if (this.opts.resumeExternalId) {
      let res: Record<string, unknown>
      try {
        res = await this.client.request<Record<string, unknown>>('thread/resume', resumeThreadParams(this.opts, await this.threadServers.mcpConfig(), workspaceConfig))
      } catch (err) {
        throw resumeFailure(err)
      }
      this.threadId = threadIdOf(res) ?? this.opts.resumeExternalId
      this.threadSettings = threadSettingsOf(res)
      const opened = reconcileOpenedThread(this.sessionId, this.threadSettings, { model: this.opts.model ?? null, effort: this.opts.effort ?? null })
      if (opened.notice) this.emit(opened.notice)
      if (opened.settings) {
        if (this.opts.model) this.shown = { model: opened.settings.model, effort: this.opts.effort ?? null }
        this.adoptOpened(opened.settings)
      }
      void this.client
        .request<{ goal: Record<string, unknown> | null }>('thread/goal/get', { threadId: this.threadId })
        .then((r) => {
          const g = r.goal ? goalFromCodex(r.goal) : null
          if (g) this.emit({ type: 'goal', sessionId: this.sessionId, goal: g })
          for (const e of this.childThreads.children.goalIs(g)) this.emit(e)
        })
        .catch(() => {})
    } else {
      const res = await this.client.request<Record<string, unknown>>('thread/start', startThreadParams(this.opts, await this.threadServers.mcpConfig(), workspaceConfig))
      this.threadId = threadIdOf(res)
      this.threadSettings = threadSettingsOf(res)
      return
    }
    this.externalId = this.threadId
  }

  private threadWritten(): void {
    if (this.externalId === null && this.threadId !== null) this.externalId = this.threadId
  }

  private onNotification(n: { method: string; params?: unknown }): void {
    this.serverRequests.noteFileChange(n)
    this.serverRequests.noteRequestEnded(n)
    this.unmapped.note(n.method)
    const from = (n.params as { threadId?: unknown } | undefined)?.threadId
    if (typeof from === 'string' && this.threadId !== null && from !== this.threadId) {
      for (const e of this.childThreads.children.push(from, n)) this.emit(e)
      this.childThreads.onChildNotification(from, n)
      this.childThreads.noteSpawn(n)
      return
    }
    if (n.method === 'turn/started') {
      this.openingTurn = turnIdOf(n.params)
      this.ledger.turnStarted(this.openingTurn)
      this.threadWritten()
    }
    if (n.method === 'turn/failed') this.ledger.turnEnded(turnIdOf(n.params), null)
    if (n.method === 'turn/completed') this.compactTurn = false

    const resumed = n.method.startsWith('item/') ? this.retry.resumed() : null
    if (resumed) this.emit(resumed)
    if (n.method === 'turn/completed') this.retry.ended()

    this.threadServers.noteAppCall(n)
    if (n.method === 'item/started' || n.method === 'item/completed') {
      const p = (n.params ?? {}) as { turnId?: string; item?: { type?: string; clientId?: string } }
      const opening = p.turnId !== undefined && p.turnId === this.openingTurn
      if (opening) this.openingTurn = null
      if (p.item?.type === 'userMessage' && p.item.clientId && p.turnId) {
        const group = this.inputGroups.get(p.item.clientId)
        if (group) {
          this.inputGroups.delete(p.item.clientId)
          if (this.ledger.taken(group, p.turnId)) this.threadWritten()
          if (opening) this.announceStart(group.flatMap((i) => (i.receipt ? [i.receipt.id] : i.name ? [i.name] : [])))
        }
      }
    }
    if (n.method === 'thread/settings/updated') {
      const { next, events } = threadSettingsChanged(this.sessionId, this.threadSettings, n.params, {
        model: this.shown?.model ?? this.opts.model ?? null,
        effort: this.shown?.effort ?? this.opts.effort ?? null,
        verbosity: this.opts.verbosity ?? null,
        serviceTier: this.opts.serviceTier ?? null,
      })
      this.threadSettings = next
      const switched = events.find((e) => e.type === 'settings_changed')
      if (switched?.type === 'settings_changed') this.shown = { model: switched.model, effort: switched.effort }
      for (const e of events) this.emit(e)
      return
    }
    if (n.method === 'mcpServer/startupStatus/updated' && !this.threadServers.firstMcpFailure(n.params)) return
    for (const e of this.childThreads.children.own(n)) this.emit(e)
    this.emitNotification(n)
    this.childThreads.noteSpawn(n)
    this.childThreads.noteTurnEnd(n)
  }

  private emitNotification(n: { method: string; params?: unknown }): void {
    for (const said of this.reasoningParts.join(n, this.streamedMessages.join(n, normalizeNotification(this.sessionId, n)))) {
      const sort = said.type === 'compaction' ? { ...said, trigger: this.compactTurn ? ('manual' as const) : ('auto' as const) } : said
      const compactAt = this.opts.autoCompactTokens
      const e = sort.type === 'context_update' && compactAt !== undefined ? { ...sort, compactAt } : sort
      if (e.type === 'message_image' && !e.data && e.path) {
        void imageEventFromDisk(this.sessionId, e.path).then((filled) => this.emit(filled))
        continue
      }
      if (e.type === 'compaction' && !this.compactions.admit(n)) continue
      if (e.type === 'tool_result' && this.childThreads.children.hold(e, launchedThreads(n))) continue
      if (e.type === 'usage_update') {
        const request = this.requests.take(n.params)
        if (request) {
          const model = this.shown?.model ?? this.opts.model ?? this.threadSettings?.model ?? null
          this.emit({ ...e, request: model ? { ...request, model } : request })
          continue
        }
      }
      if (e.type === 'activity' && !this.retry.admit(e.activity)) continue
      if (n.method === 'turn/completed' && (e.type === 'turn_complete' || e.type === 'error' || (e.type === 'state_change' && e.reason === 'interrupted'))) {
        const turn = turnIdOf(n.params)
        if (e.type === 'state_change') {
          const ours = !!turn && this.ledger.stopSent(turn)
          console.error(`[codex] ${this.sessionId.slice(0, 8)} turn ${turn ?? '?'} interrupted ${ours ? 'by a stop from Centralu' : 'by Codex, not by a stop from Centralu'}`)
        }
        this.ledger.turnEnded(turn, e.type === 'error' ? { how: 'failed', error: e.error } : { how: e.type === 'turn_complete' ? 'complete' : 'interrupted' })
        continue
      }
      if (e.type === 'error') this.ledger.failed(new Error(e.error.message))
      this.emit(e)
    }
  }

  sendTracked(text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }): Promise<void> {
    return this.ledger.sendTracked(text, observer, opts?.id)
  }

  private announceStart(inputs: readonly string[]): void {
    this.startInputs = inputs
    try {
      this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    } finally {
      this.startInputs = null
    }
  }

  turnStartInputs(): readonly string[] | null {
    return this.startInputs
  }

  send(text: string, opts?: { origin?: InputOrigin; words?: string; id?: string; attachments?: readonly Attachment[] }): void {
    this.ledger.send(withAttachmentPaths(text, opts?.attachments), opts?.id, personsWords(text, opts))
  }

  queuedInputs(): number {
    return this.ledger.waiting
  }

  nudge(text: string): boolean | Promise<boolean> {
    const turnId = this.ledger.steerable()
    if (!this.threadId || turnId === null) return false
    return this.client.request('turn/steer', { threadId: this.threadId, input: [{ type: 'text', text }], expectedTurnId: turnId }).then(
      () => true,
      () => false,
    )
  }

  private write(inputs: readonly MidTurnInput[], queued: boolean): { answer: Promise<unknown>; blocking?: boolean } {
    if (!this.threadId) return { answer: Promise.reject(new Error('Thread is not ready')) }
    const [first] = inputs
    const command = queued || !first ? null : this.slashCommands.run(first.text)
    if (command?.blocks) {
      this.compactTurn = command.blocks === 'compact'
      const answer = command.request.catch((err: unknown) => {
        this.compactTurn = false
        throw err
      })
      return { answer, blocking: true }
    }
    if (command) return { answer: command.request }
    const clientId = inputs.find((i) => i.receipt)?.receipt?.id ?? inputs.find((i) => i.name)?.name
    if (clientId) this.inputGroups.set(clientId, [...inputs])
    const answer = this.client
      .request('turn/start', {
        threadId: this.threadId,
        ...(clientId ? { clientUserMessageId: clientId } : {}),
        input: inputs.map(({ text }) => ({ type: 'text', text })),
        ...this.turnSettings(),
      })
      .then((res) => {
        if (this.ledger.taken(inputs, turnIdOf(res))) this.threadWritten()
      })
      .catch((err: unknown) => {
        if (clientId) this.inputGroups.delete(clientId)
        throw err
      })
    return { answer }
  }

  private turnSettings(): { model?: string; effort?: string } {
    const { model, effort } = this.shown ?? { model: this.opts.model ?? null, effort: this.opts.effort ?? null }
    return {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    }
  }

  respondApproval(requestId: string, decision: ApprovalDecision, _scope?: ApprovalScope, matcher?: string): boolean {
    return this.serverRequests.respondApproval(requestId, decision, _scope, matcher)
  }

  applyRules(matchers: readonly string[]): void {
    this.serverRequests.applyRules(matchers)
  }

  listCommands(): Promise<{ name: string; description?: string; argumentHint?: string }[]> {
    return this.slashCommands.list()
  }

  interrupt(): void {
    this.ledger.stopByPerson()
  }

  stopping(): boolean {
    return this.ledger.stopping
  }

  private releaseCards(): void {
    this.opts.apps?.cancelAll()
    for (const requestId of this.serverRequests.approvals.ids((a) => a.threadId === null || a.threadId === this.threadId)) {
      this.respondApproval(requestId, 'deny')
    }
  }

  async stopBackgroundTask(taskId: string): Promise<void> {
    const turnId = this.childThreads.children.turnOf(taskId)
    if (!turnId) throw new Error('That child agent has no running turn to stop')
    await this.client.request('turn/interrupt', { threadId: taskId, turnId })
  }

  watchBackgroundStart(): void {
    watchBackgroundResume({
      sessionId: this.sessionId,
      emit: (e) => this.emit(e),
      closed: () => this.ledger.closed,
      ready: this.ready,
      unsentNote: () => this.unsentNote(),
      dispose: () => this.dispose(),
    })
  }

  private unsentNote(): string {
    const unsent = this.ledger.takeQueued()
    return unsent > 0 ? ` — ${undeliveredText(unsent, 'were sent while it was opening')}` : ''
  }

  dispose(): Promise<void> {
    return this.ledger.dispose()
  }

  private async close(): Promise<void> {
    this.opts.apps?.close()
    this.serverRequests.closeApprovals()
    await this.client.dispose()
  }

}
