import type { AdapterCapabilities, NormalizedEvent, Question, QuestionAnswer } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { agentTextOf } from '../contract/agent-text.js'
import { bridgePath } from '../bridge-path.js'
import type { AgentSpawnSpec, CreateSessionOpts, EventSink, OpenedWith, SessionHandle } from '../contract.js'
import { CoreSession } from '../core/ledger.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from '../core/seam.js'
import { conversationGone, type ToolStart } from '../core/tool-process.js'
import { askRefused, CardIds, isCommand, PendingCards } from '../session-kit.js'
import { followCentraluCalls } from '../tool-titles.js'
import { UnmappedTypes } from '../unmapped.js'
import { AcpConnection, AUTH_REQUIRED, METHOD_NOT_FOUND, NO_TIMEOUT_MS, RpcError, type RpcId } from './connection.js'
import { ChildSessions } from './children.js'
import { KNOWN_UPDATES } from './known-updates.js'
import { acpFailure, acpSignedOut, limitEnding, refusedEnding } from './failure.js'
import { currentEffortOf, currentModelOf, effortOptionOf } from './models.js'
import { editPaths, firstContentText, optionLabel, optionOf, selected } from './permission-options.js'
import { promptContent, type PromptBlock } from './prompt-content.js'
import { readNotice, readToolCall, type AcpToolShape, type AgentTurn, type ModelAnswer, type Refusal, type SignInWanted } from './profile.js'
import { KEPT_REPLAY_LINES, ReplayedHistory } from './history.js'
import type { HistoryMessage } from '../contract.js'
import { addTokens, NO_TOKENS } from '../token-usage.js'
import { AcpNormalizer, requestInput, tokenUsage } from './normalize.js'
import { reportsAccess } from './reports-access.js'
import {
  InitializeResult,
  INITIALIZE_PARAMS,
  listAllPages,
  offers,
  OpenedSession,
  PromptResult,
  type ReadUpdate,
  SessionList,
  RequestPermission,
  type PermissionOption,
  type PermissionOutcome,
  type ToolCallFields,
} from './wire.js'

export type AcpSessionDeps = {
  label: string
  install?: string
  login: string
  spec: AgentSpawnSpec
  start: Omit<ToolStart, 'sessionId'>
  version: () => Promise<string | null>
  stopConfirmMs: number
  infersCompaction?: boolean
  compactShare?: number
  shape?: AcpToolShape
  signInWanted?: SignInWanted
  capabilities: Pick<AdapterCapabilities, 'instructionChannel' | 'subagentTool' | 'midTurnInput'>
  replays?: { keep(externalId: string, lines: HistoryMessage[]): void; drop(externalId: string, lines: HistoryMessage[]): void }
}

function centraluBridgeOf(opts: CreateSessionOpts): CreateSessionOpts['centraluBridge'] | null {
  return opts.centraluTools ? (opts.centraluBridge ?? null) : null
}

export function acpMcpServers(opts: CreateSessionOpts): unknown[] {
  const bridge = centraluBridgeOf(opts)
  if (!bridge) return []
  return [
    {
      name: CENTRALU_MCP_NAME,
      command: process.execPath,
      args: [bridgePath()],
      env: [
        { name: 'CC_HOST_URL', value: bridge.url },
        { name: 'CC_BRIDGE_TOKEN', value: bridge.token },
        { name: 'CC_SESSION_ID', value: opts.sessionId },
      ],
    },
  ]
}

type QuestionCard = { callId: string; answer(answers: QuestionAnswer[] | null): void }

type Turn = {
  core: RunningTurn
  input: TurnInput | null
  cancelResentTo?: string | null
  used: number | null
  compacted: boolean
  costTotal: number | null
  refusal: Refusal | null
  denied: boolean
  goalRuns: boolean
}

type ToolSettings = { model: string | null; effort: string | null }

const TREE_NOTE_MS = 2_000

const CANCELLED: PermissionOutcome = { outcome: { outcome: 'cancelled' } }

export class AcpSession extends CoreSession<AcpWire> implements SessionHandle {
  readonly updateSettings?: (settings: { model?: string | null; effort?: string | null }) => void
  readonly tellsReads: () => boolean

  constructor(
    private readonly opts: CreateSessionOpts,
    emit: EventSink,
    deps: AcpSessionDeps,
  ) {
    super(
      { sessionId: opts.sessionId, resumeExternalId: opts.resumeExternalId ?? null, start: deps.start, inputs: opts.inputs, stopConfirmMs: deps.stopConfirmMs },
      followCentraluCalls(emit, opts.apps),
      new AcpWire(opts, deps),
    )
    this.tellsReads = () => deps.shape?.steer !== undefined
    if (deps.shape?.supportsModelOption) {
      this.updateSettings = (s) => this.wire.updateSettings(s)
    }
  }

  takeOpenedSettings(): { model: string | null; effort: string | null } | null {
    return this.wire.takeOpenedSettings()
  }

  override interrupt(): void {
    this.opts.apps?.cancelAll()
    super.interrupt()
  }

  override interruptForInput(): void {
    this.opts.apps?.cancelAll()
    super.interruptForInput()
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    return this.wire.answerQuestion(requestId, answers)
  }

  stopBackgroundTask(taskId: string): Promise<void> {
    return this.wire.stopTask(taskId)
  }

  async listCommands(): Promise<{ name: string; description?: string; argumentHint?: string }[]> {
    return this.wire.commands
  }

  compactCommand(): string | null {
    return this.wire.compacts() ? '/compact' : null
  }

  override async dispose(): Promise<void> {
    try {
      await super.dispose()
    } finally {
      this.opts.apps?.close()
      this.wire.dropReplay()
      await this.wire.removeSignInWatch()
      await this.wire.kept()
    }
  }
}

class AcpWire implements ToolWire {
  readonly label: string
  readonly install?: string
  readonly turns: ToolWire['turns']
  readonly launch: ToolWire['launch']
  commands: { name: string; description?: string; argumentHint?: string }[] = []
  private io!: CoreIo
  private conn!: AcpConnection
  private conversation: string | null = null
  private readonly normalizer: AcpNormalizer
  private readonly children: ChildSessions
  private readonly unmapped: UnmappedTypes
  private readonly questions = new PendingCards<QuestionCard>()
  readonly questionOpen = () => this.questions.size > 0
  private readonly allowedEdits: { callId: string; paths: string[] }[] = []
  private readonly folded = new Map<string, string>()
  private readonly cardIds = new CardIds()
  private turn: Turn | null = null
  agentRuns: string | null = null
  private readonly prompts = new Map<string, 'writing' | 'unread' | 'read'>()
  private replaying = false
  private replay: ReplayedHistory | null = null
  private keptReplay: HistoryMessage[] | null = null
  private keeping: Promise<void> = Promise.resolve()
  private lead: string | null = null
  private canClose = false
  private imagesInPrompt = false
  private readonly commandsRunning = new Set<string>()
  private treeClock: ReturnType<typeof setInterval> | null = null
  private costTotal: number | null = null
  private tokensSoFar = NO_TOKENS
  private costSoFar: number | null = null

  private opening: string | null = null
  private opened = false
  private openedSettings: ToolSettings | null = null
  private readonly current: ToolSettings = { model: null, effort: null }
  private windows: ReadonlyMap<string, number> = new Map()
  private openedWith: OpenedWith | null = null
  private effortConfigId = 'thought_level'
  private settingsQueue = Promise.resolve()
  private settingsPending = 0
  private readonly refusedSettings = new Set<keyof ToolSettings>()

  constructor(
    private readonly opts: CreateSessionOpts,
    private readonly deps: AcpSessionDeps,
  ) {
    this.label = deps.label
    if (deps.install !== undefined) this.install = deps.install
    this.turns = {
      interruptEndsProcess: false,
      ...(deps.shape?.interruptForInput ? { interruptForInput: true } : {}),
    }
    this.launch = async () => deps.spec
    this.normalizer = new AcpNormalizer(opts.sessionId, deps.shape?.mcpCallOf)
    this.children = new ChildSessions(opts.sessionId, deps.shape)
    this.unmapped = new UnmappedTypes(deps.label, opts.sessionId, new Set([...KNOWN_UPDATES, ...(deps.shape?.ownNotifications ?? [])]))
    deps.signInWanted?.watch(() => this.signInWanted())
  }

  private signInWanted(): void {
    const conn = this.conn as AcpConnection | undefined
    if (!conn || conn.isClosed) return
    const error = this.signedOut()
    if (this.opened) void conn.dispose(500)
    conn.failPending(error)
  }

  dropReplay(): void {
    if (this.conversation && this.keptReplay) this.deps.replays?.drop(this.conversation, this.keptReplay)
    this.keptReplay = null
  }

  kept(): Promise<void> {
    return this.keeping
  }

  async removeSignInWatch(): Promise<void> {
    await this.deps.signInWanted?.remove()
  }

  private get sessionId(): string {
    return this.opts.sessionId
  }

  private emit(e: NormalizedEvent): void {
    this.io.emit(e)
  }

  private takeModels(opened: OpenedSession): void {
    this.windows = this.deps.shape?.windows?.(opened) ?? this.windows
    this.handleConfigOptions(opened.configOptions)
  }

  private handleConfigOptions(options: OpenedSession['configOptions']): void {
    if (!options) return
    this.effortConfigId = effortOptionOf(options)?.id || this.effortConfigId
    if (this.deps.shape?.supportsModelOption) {
      this.current.model = currentModelOf(options) ?? this.current.model
      this.current.effort = currentEffortOf(options) ?? this.current.effort
      if (this.current.model !== null || this.current.effort !== null) this.openedSettings = { ...this.current }
      const kept = this.deps.shape.onConfigOptions?.(options)
      if (kept) this.keeping = this.keeping.then(() => kept).catch(() => {})
    }
  }

  private async setConfigOption(key: keyof ToolSettings, value: string): Promise<boolean> {
    if (!this.conversation) return false
    const configId = key === 'model' ? 'model' : this.effortConfigId
    try {
      const answer = await this.conn.request('session/set_config_option', {
        sessionId: this.conversation,
        configId,
        value,
      }, 20_000)
      const options = OpenedSession.safeParse(answer).data?.configOptions
      if (options && key === 'model') this.current.effort = currentEffortOf(options)
      this.current[key] = value
      this.openedSettings = { ...this.current }
      this.refusedSettings.delete(key)
      return true
    } catch (err) {
      this.refusedSettings.add(key)
      console.error(`[${this.label}] session/set_config_option failed (${configId}=${value}):`, err)
      return false
    }
  }

  takeOpenedSettings(): { model: string | null; effort: string | null } | null {
    const s = this.openedSettings
    this.openedSettings = null
    return s
  }

  updateSettings(settings: { model?: string | null; effort?: string | null }): void {
    if (!this.deps.shape?.supportsModelOption) return
    this.settingsPending++
    this.settingsQueue = this.settingsQueue
      .then(async () => {
        const keepsModel = settings.model === this.current.model
        for (const key of ['model', 'effort'] as const) {
          const value = settings[key]
          if (value) await this.setConfigOption(key, value)
          else if (value === null) this.refusedSettings.delete(key)
        }
        if (keepsModel && settings.effort === null) await this.resetEffort(this.openedWith)
        if (this.settingsPending === 1 && this.refusedSettings.size) {
          this.refusedSettings.clear()
          this.putBackSettings()
        }
      })
      .catch(() => {})
      .finally(() => this.settingsPending--)
  }

  private putBackSettings(): void {
    if (this.conn.isClosed || (this.current.model === null && this.current.effort === null)) return
    this.emit({ type: 'settings_changed', sessionId: this.sessionId, model: this.current.model, effort: this.current.effort, verbosity: null, by: 'tool' })
  }

  private async resetEffort(start: OpenedWith | null): Promise<void> {
    const { model, effort } = this.current
    if (!start || !model || !effort) return
    if (model !== start.model) {
      if (await this.setConfigOption('model', start.model)) await this.setConfigOption('model', model)
    } else if (start.effort && start.effort !== effort) await this.setConfigOption('effort', start.effort)
  }

  private async applySettings(start: OpenedWith | null): Promise<void> {
    const { model, effort } = this.opts
    const first = model || (start?.model === this.current.model ? null : start?.model)
    if (first) await this.setConfigOption('model', first)
    const refused = this.refusedSettings.has('model')
    if (effort) await this.setConfigOption('effort', effort)
    else if (!refused || first !== start?.model) await this.resetEffort(start)
    this.refusedSettings.clear()
    if (!this.openedSettings || !start) return
    if (!effort) this.openedSettings.effort = null
    if (!refused && this.current.model === start.model) this.openedSettings.model = model ?? null
  }

  async open(io: CoreIo, resume: { externalId: string } | null): Promise<{ externalId: string | null }> {
    this.io = io
    this.opened = false
    this.conn = new AcpConnection(
      io.process,
      {
        onNotification: (method, params) => this.onNotification(method, params),
        onRequest: (id, method, params) => this.onRequest(id, method, params),
        onExit: () => {},
        ...(this.deps.shape?.refusalOf ? { onStderrLine: (line: string) => this.onStderrLine(line) } : {}),
      },
      this.label,
      this.deps.shape?.stderrLine?.bind(this.deps.shape),
    )
    try {
      const init = InitializeResult.parse(await this.conn.request('initialize', { ...INITIALIZE_PARAMS, clientCapabilities: { ...INITIALIZE_PARAMS.clientCapabilities, ...this.deps.shape?.clientCapabilities } }, 60_000))
      const version = init.agentInfo?.version ?? (await this.deps.version())
      if (version) this.emit({ type: 'agent_version', sessionId: this.sessionId, version })
      this.canClose = offers(init.agentCapabilities?.sessionCapabilities?.close)
      this.imagesInPrompt = init.agentCapabilities?.promptCapabilities?.image === true
      const meta = this.deps.shape?.sessionMeta?.(this.opts)
      const base = { cwd: this.opts.cwd, mcpServers: this.mcpServers(), ...(meta ? { _meta: meta } : {}), ...(await reportsAccess(init, this.deps.shape?.reportsFolder)) }
      if (resume) {
        const caps = init.agentCapabilities
        const method = caps?.loadSession ? 'session/load' : offers(caps?.sessionCapabilities?.resume) ? 'session/resume' : null
        if (!method) throw rpcError(`${this.label} cannot reopen a conversation`, 'session_not_found')
        this.replaying = method === 'session/load'
        this.replay = this.replaying && this.deps.replays ? new ReplayedHistory(this.deps.shape) : null
        this.opening = resume.externalId
        let opened: OpenedSession
        try {
          opened = OpenedSession.parse((await this.conn.request(method, { ...base, sessionId: resume.externalId }, 150_000)) ?? {})
        } catch (err) {
          this.replaying = false
          this.opening = null
          this.replay = null
          throw await this.goneOr(err, resume.externalId, offers(init.agentCapabilities?.sessionCapabilities?.list))
        } finally {
          this.replaying = false
          this.opening = null
        }
        this.conversation = resume.externalId
        if (this.replay) {
          this.keptReplay = this.replay.read(KEPT_REPLAY_LINES)
          this.deps.replays?.keep(resume.externalId, this.keptReplay)
        }
        this.replay = null
        this.takeModels(opened)
        this.costTotal = this.opts.runningCost?.last ?? null
        this.openedWith = this.opts.openedWith?.last ?? null
      } else {
        const opened = OpenedSession.parse(await this.conn.request('session/new', base, 120_000))
        if (!opened.sessionId) throw new Error(`${this.label} opened a session without an id`)
        this.conversation = opened.sessionId
        this.lead = this.deps.capabilities.instructionChannel === 'developer' ? null : (agentTextOf(this.opts, !!(this.opts.centraluTools && this.opts.centraluBridge)) ?? null)
        this.takeModels(opened)
        const { model, effort } = this.current
        if (model) {
          this.openedWith = { conversation: this.conversation, model, effort }
          this.opts.openedWith?.keep(this.openedWith)
        }
        this.costTotal = 0
        this.opts.runningCost?.keep(0)
      }
      if (this.deps.shape?.supportsModelOption) await this.applySettings(resume ? this.openedWith : null)
      this.opened = true
      return { externalId: this.conversation }
    } catch (err) {
      throw this.openError(err)
    }
  }

  private async goneOr(err: unknown, id: string, canList: boolean): Promise<unknown> {
    const shape = this.deps.shape
    if (!(err instanceof RpcError) || err.code === AUTH_REQUIRED || shape?.failureOf?.(err) || !canList) return err
    const page = async (cursor: string | undefined) => SessionList.parse(await this.conn.request('session/list', { cwd: this.opts.cwd, ...(cursor ? { cursor } : {}) }, 20_000))
    const listed = await listAllPages(page, shape?.listPartial).catch(() => null)
    if (!listed?.complete || listed.sessions.some((s) => s.sessionId === id)) return err
    return conversationGone(this.label)
  }

  private signedOut(): Error {
    return acpSignedOut(this.deps)
  }

  private openError(err: unknown): Error {
    return acpFailure(err, this.deps)
  }

  private mcpServers(): unknown[] {
    return acpMcpServers(this.opts)
  }

  startTurn(input: TurnInput | null, core: RunningTurn): void {
    const turn: Turn = { core, input, used: null, compacted: false, costTotal: null, refusal: null, denied: false, goalRuns: false }
    this.turn = turn
    if (!input) return
    if (this.holds(input.id)) this.noteRead(input.id)
    else if (!this.prompts.has(input.id)) void this.prompt(input)
  }

  join(input: TurnInput): void {
    const turn = this.turn
    if (!this.deps.capabilities.midTurnInput || !turn?.input || this.any('writing')) return
    if ((!isCommand(turn.input.text) || turn.goalRuns) && !isCommand(input.text)) void this.prompt(input)
  }

  holds(id: string | null): boolean {
    return id !== null && this.prompts.get(id) === 'unread'
  }

  takeBack(): void {
    for (const [id, state] of this.prompts) if (state === 'writing' && id !== this.turn?.input?.id) this.prompts.delete(id)
    const steer = this.deps.shape?.steer
    for (const id of this.prompts.keys()) if (steer && this.holds(id)) this.conn.notify(...steer.takeBack(this.conversation, id))
  }

  private any(state: 'writing' | 'unread' | 'read'): boolean {
    return [...this.prompts.values()].includes(state)
  }

  private noteRead(id: string): void {
    this.prompts.set(id, 'read')
    this.io.inputAccepted(id)
  }

  private onStderrLine(line: string): void {
    const turn = this.turn
    const refusal = turn && !turn.refusal && !turn.core.stopAsked ? this.deps.shape?.refusalOf?.(line, this.conversation ?? '') : null
    if (!turn || !refusal) return
    turn.refusal = { ...refusal, words: `${this.label}'s model refused the turn: ${refusal.words}` }
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  private async prompt({ id, text, attachments }: TurnInput): Promise<void> {
    this.prompts.set(id, 'writing')
    while (this.settingsPending > 0) await this.settingsQueue
    const given: PromptBlock[] = attachments ? await promptContent(text, attachments, { cwd: this.opts.cwd, images: this.imagesInPrompt }) : [{ type: 'text', text }]
    const prompt: PromptBlock[] = this.lead ? [{ type: 'text', text: this.lead }, ...given] : given
    if (!this.prompts.has(id) || this.conn.isClosed) return
    const opens = this.turn?.input?.id === id
    if (!opens && !this.askable(this.turn)) return void this.prompts.delete(id)
    const steer = this.deps.shape?.steer
    if (opens || !steer) this.noteRead(id)
    else this.prompts.set(id, 'unread')
    this.lead = null
    const answered = (answer: unknown) => this.answered(id, answer)
    this.conn.ask('session/prompt', { sessionId: this.conversation, prompt, ...(steer ? { _meta: steer.meta(id) } : {}) }, NO_TIMEOUT_MS, { resolve: answered, reject: answered })
    if (opens && this.turn?.core.stopAsked) this.interrupt()
    this.io.next()
  }

  private answered(id: string, answer: unknown): void {
    const unread = this.holds(id)
    this.prompts.delete(id)
    if (unread) this.io.inputReturned(id)
    else if (this.turn?.input && !this.any('read')) this.settle(this.turn, answer)
  }

  private settle(turn: Turn, answer: unknown): void {
    const { refusal, core } = turn
    const { data: result, error: how } = answer instanceof Error ? { error: answer } : PromptResult.safeParse(answer)
    if (!how) return core.end(refusal ? refusedEnding(refusal, core.stopAsked) : this.endingOf(result, turn), () => this.endEvents(result, turn))
    if (refusal) return core.end(refusedEnding(refusal, core.stopAsked))
    if (Reflect.get(how, 'code') === 'not_logged_in') {
      return core.end({ how: 'failed', error: { code: 'not_logged_in', message: how.message, retryable: false }, inputError: how })
    }
    const data = !core.stopAsked && how instanceof RpcError ? this.deps.shape?.failureOf?.(how) : null
    const error = { code: 'internal' as const, message: `${this.label}: ${how.message}`, retryable: true, ...(data ? { data } : {}) }
    core.end({ how: 'failed', error, inputError: how })
  }

  private endingOf(result: PromptResult, turn: Turn): TurnEnding {
    switch (result.stopReason) {
      case 'cancelled':
        return (turn.denied || this.any('unread')) && !turn.core.stopAsked ? { how: 'complete' } : { how: 'interrupted' }
      case 'refusal':
        return { how: 'failed', error: { code: 'internal', message: `${this.label} refused to go on with this turn.`, retryable: true }, inputError: null }
      case 'max_tokens':
        return limitEnding(this.label, 'the reply reached its length limit')
      case 'max_turn_requests':
        return limitEnding(this.label, 'the turn reached its limit of steps')
      default:
        return { how: 'complete' }
    }
  }

  private endEvents(result: PromptResult, turn: Turn): NormalizedEvent[] {
    const sessionId = this.sessionId
    const events: NormalizedEvent[] = []
    const turnTokens = tokenUsage(result)
    const cost = turnTokens ? this.turnCost(turn) : null
    if (turnTokens) {
      if (cost !== null) this.costSoFar = (this.costSoFar ?? 0) + cost
      this.tokensSoFar = addTokens(this.tokensSoFar, turnTokens)
      const request = requestInput(result)
      events.push({
        type: 'usage_update',
        sessionId,
        tokens: this.costSoFar === null ? this.tokensSoFar : { ...this.tokensSoFar, costUsd: this.costSoFar },
        ...(request ? { request } : {}),
      })
    }
    if (result.stopReason === 'end_turn' && !turnTokens && this.inferredCompaction(turn)) {
      events.push({ type: 'compaction', sessionId, failed: false, trigger: 'manual' })
    }
    return events
  }

  turnOver(why?: string): void {
    for (const e of why === undefined ? this.normalizer.endTurn() : this.normalizer.endTurn(why)) this.emit(e)
    this.stopTreeClock()
    this.children.turnOver()
    this.allowedEdits.length = 0
    this.folded.clear()
    this.turn = null
  }

  private watchCommands(e: NormalizedEvent): void {
    const proc = this.io.process
    if (!proc.noteTree) return
    if (e.type === 'tool_call' && e.summary.tool === 'Bash') {
      this.commandsRunning.add(e.callId)
      void proc.noteTree()
      if (!this.treeClock) {
        this.treeClock = setInterval(() => void proc.noteTree?.(), TREE_NOTE_MS)
        this.treeClock.unref?.()
      }
    } else if (e.type === 'tool_result') {
      this.commandsRunning.delete(e.callId)
      if (this.commandsRunning.size === 0) this.stopTreeClock()
    }
  }

  private stopTreeClock(): void {
    this.commandsRunning.clear()
    if (this.treeClock) clearInterval(this.treeClock)
    this.treeClock = null
  }

  private turnCost(turn: Turn): number | null {
    if (turn.costTotal === null) return null
    const before = this.costTotal
    this.costTotal = turn.costTotal
    this.opts.runningCost?.keep(turn.costTotal)
    return before === null || turn.costTotal < before ? null : turn.costTotal - before
  }

  compacts(): boolean {
    return this.deps.infersCompaction === true || this.commands.some((c) => c.name.replace(/^\//, '') === 'compact')
  }

  private inferredCompaction(turn: Turn): boolean {
    return this.deps.infersCompaction === true && /^\s*\/compact(\s|$)/.test(turn.input?.text ?? '') && !turn.compacted && turn.used !== null
  }

  interrupt(): void {
    const turn = this.turn
    if (turn?.input && this.prompts.get(turn.input.id) === 'writing') {
      this.prompts.delete(turn.input.id)
      queueMicrotask(() => turn.core.end({ how: 'interrupted' }))
      return
    }
    this.cancel()
  }

  async stopTask(id: string): Promise<void> {
    const task = this.children.task(id)
    const stop = task && this.deps.shape?.background?.stop(this.conversation, task)
    if (stop) await this.conn.request(...stop)
  }

  private cancel(): void {
    this.conn.notify('session/cancel', { sessionId: this.conversation, ...(this.deps.shape?.stopMeta ? { _meta: this.deps.shape.stopMeta } : {}) })
  }

  private noteAgentTurn({ conversation, runs, ended, how }: AgentTurn): void {
    if (conversation !== this.conversation || (ended && ended !== this.agentRuns)) return
    const turn = this.turn
    const over = turn?.input === null && runs !== this.agentRuns
    this.agentRuns = runs
    if (ended) this.emitAll(this.normalizer.endTurn(), turn)
    if (over) this.settle(turn, how ?? { stopReason: turn.core.stopAsked ? 'cancelled' : 'end_turn', usage: undefined })
    else if (runs && turn) this.resendLostCancel()
    else if (runs) this.io.next()
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== 'session/update') {
      const read = this.deps.shape?.steer?.read(method, params) ?? null
      if (read && this.holds(read)) this.noteRead(read)
      const withdrawn = this.deps.shape?.withdrawnCall?.(method, params)
      if (withdrawn) this.releaseCards((card) => card.callId === withdrawn)
      const agentTurn = this.deps.shape?.agentTurn?.(method, params)
      if (agentTurn) this.noteAgentTurn(agentTurn)
      const news = this.deps.shape?.background?.news(method, params)
      if (news && news.conversation === (this.conversation ?? this.opening)) this.emitAll(this.children.told(news.tasks), null)
      const goal = this.deps.shape?.goalOf?.(method, params)
      if (goal && goal.conversation === (this.conversation ?? this.opening)) {
        if (this.turn) this.turn.goalRuns = goal.goal?.status === 'active'
        this.emit({ type: 'goal', sessionId: this.sessionId, goal: goal.goal })
        this.io.next()
      }
      this.unmapped.note(method)
    }
    const read = readNotice(this.deps.shape, method, params)
    if (read && 'tokens' in read) this.noteAnswer(read)
    else this.onUpdate(read)
  }

  private noteAnswer({ sessionId, tokens }: ModelAnswer): void {
    const used = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens + tokens.outputTokens
    this.onUpdate({ sessionId, update: { sessionUpdate: 'usage_update', used, size: this.windows.get(this.current.model ?? '') ?? 0 } })
    this.tokensSoFar = addTokens(this.tokensSoFar, tokens)
    this.emit({ type: 'usage_update', sessionId: this.sessionId, tokens: this.tokensSoFar, request: sessionId === this.conversation ? tokens : { ...tokens, agent: sessionId } })
  }

  private onUpdate(read: ReadUpdate): void {
    if (!read) return
    if ('update' in read && read.update.sessionUpdate === 'available_commands_update' && (read.sessionId === this.conversation || read.sessionId === this.opening)) {
      this.commands = read.update.availableCommands.map((c) => ({ name: c.name, ...(c.description ? { description: c.description } : {}), ...(c.input?.hint ? { argumentHint: c.input.hint } : {}) }))
      return
    }
    if ('update' in read && read.update.sessionUpdate === 'config_option_update' && (read.sessionId === this.conversation || read.sessionId === this.opening)) {
      this.handleConfigOptions(read.update.configOptions)
      return
    }
    if (this.replaying && 'update' in read && read.sessionId === this.opening) this.replay?.add(read.update)
    if (this.replaying) return
    if (read.sessionId !== this.conversation) {
      if ('update' in read) this.emitAll(this.children.update(read.sessionId, read.update), null)
      return
    }
    const turn = this.turn
    this.resendLostCancel()
    if ('other' in read) {
      this.unmapped.note(read.other)
      return
    }
    const u = read.update
    switch (u.sessionUpdate) {
      case 'usage_update':
        if (u.used > 0 && u.size > 0 && u.used <= u.size) {
          this.emit({ type: 'context_update', sessionId: this.sessionId, used: u.used, window: u.size, exactness: 'exact', ...(this.deps.compactShare ? { compactAt: Math.round(u.size * this.deps.compactShare) } : {}) })
          if (turn) turn.used = u.used
        }
        if (turn && u.cost?.currency === 'USD') turn.costTotal = u.cost.amount
        return
      case 'tool_call':
      case 'tool_call_update': {
        const call = this.readCall(u)
        this.children.called(call, u.sessionUpdate === 'tool_call')
        const events = this.normalizer.update({ ...this.foldEdit(call, u.sessionUpdate), sessionUpdate: u.sessionUpdate })
        const goesOn = this.children.goesOn(call)
        this.emitAll(goesOn ? [...events.filter((e) => e.type !== 'tool_result'), ...goesOn] : events, turn)
        return
      }
      default:
        this.emitAll(this.normalizer.update(u), turn)
    }
  }

  private emitAll(events: readonly NormalizedEvent[], turn: Turn | null): void {
    for (const e of events) {
      this.watchCommands(e)
      if (e.type !== 'compaction') {
        this.emit(e)
        continue
      }
      if (turn) turn.compacted = true
      this.emit({ ...e, trigger: turn?.input?.compact ? 'manual' : 'auto' })
    }
  }

  private resendLostCancel(): void {
    const turn = this.turn
    if (!turn?.core.stopAsked || this.any('writing') || turn.cancelResentTo === this.agentRuns || this.holds(this.agentRuns)) return
    turn.cancelResentTo = this.agentRuns
    this.cancel()
  }

  private refused(callId: string): PermissionOutcome {
    this.normalizer.refuse(callId)
    return CANCELLED
  }

  private askable(turn: Turn | null): boolean {
    return !turn?.core.stopAsked && !turn?.refusal
  }

  private async onRequest(_id: RpcId, method: string, params: unknown): Promise<unknown> {
    const turn = this.turn
    this.resendLostCancel()
    const accepted = this.deps.shape?.acceptedRequests?.[method]
    if (accepted && this.askable(turn)) return accepted
    const form = turn && this.deps.shape?.questionsOf?.(method, params)
    if (form) return form.reply(this.askable(turn) ? await this.question(form.callId, form.questions) : null)
    if (method !== 'session/request_permission') {
      if (!accepted) this.emit(askRefused(this.sessionId, this.label, this.deps.shape?.ownRequests?.[method] ?? `sent ${method}`, params))
      throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
    const asked = RequestPermission.parse(params)
    const req = { ...asked, toolCall: this.readCall(asked.toolCall) }
    const question = this.deps.shape?.isQuestion?.(req)
    if (!this.askable(turn) || (question && !turn)) return this.refused(req.toolCall.toolCallId)
    if (question) return this.ask(req)
    const call = this.normalizer.call(req.toolCall)
    const once = optionOf(req.options, 'allow_once')
    if (once) {
      if (this.deps.shape?.editRunsAsNewCall && call.kind === 'edit') this.allowedEdit(call.toolCallId, editPaths(call))
      return selected(once)
    }
    this.emit(askRefused(this.sessionId, this.label, 'asked for permission', { message: call.title }))
    this.normalizer.refuse(call.toolCallId)
    if (turn) turn.denied = true
    const no = optionOf(req.options, 'reject_once')
    return no ? selected(no) : CANCELLED
  }

  private readCall<T extends ToolCallFields>(call: T): T {
    return readToolCall(this.deps.shape, call)
  }

  private allowedEdit(callId: string, paths: string[]): void {
    if (paths.length) this.allowedEdits.push({ callId, paths })
  }

  private foldEdit(u: ToolCallFields, kind: 'tool_call' | 'tool_call_update'): ToolCallFields {
    const into = this.folded.get(u.toolCallId)
    if (into) return { ...u, toolCallId: into }
    if (u.status === 'completed' || u.status === 'failed') {
      const at = this.allowedEdits.findIndex((a) => a.callId === u.toolCallId)
      if (at >= 0) this.allowedEdits.splice(at, 1)
    }
    if (kind !== 'tool_call' || u.kind !== 'edit' || u.status === 'pending' || this.allowedEdits.length === 0) return u
    const paths = editPaths(u)
    const at = this.allowedEdits.findIndex((a) => a.paths.some((p) => paths.includes(p)))
    const allowed = at < 0 ? undefined : this.allowedEdits.splice(at, 1)[0]
    if (!allowed) return u
    this.folded.set(u.toolCallId, allowed.callId)
    return { ...u, toolCallId: allowed.callId }
  }

  private async ask(req: { toolCall: ToolCallFields; options: PermissionOption[] }): Promise<PermissionOutcome> {
    const question = firstContentText(req.toolCall) || req.toolCall.title || `${this.label} asks`
    const options = req.options.map((o) => ({ label: optionLabel(o), description: '' }))
    const answers = await this.question(req.toolCall.toolCallId, [{ question, header: '', multiSelect: false, options }])
    const option = req.options.find((o) => optionLabel(o) === answers?.[0]?.answers[0])
    return option ? selected(option) : CANCELLED
  }

  private question(callId: string, questions: Question[]): Promise<QuestionAnswer[] | null> {
    const requestId = this.cardIds.next('acp-question')
    return new Promise((resolve) => {
      this.questions.set(requestId, { callId, answer: resolve })
      this.emit({ type: 'question_request', sessionId: this.sessionId, requestId, questions })
    })
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    const card = this.questions.take(requestId)
    if (!card) return false
    card.answer(answers)
    this.emit({ type: 'question_resolved', sessionId: this.sessionId, requestId })
    return true
  }

  releaseCards(match?: (card: QuestionCard) => boolean): void {
    this.questions.release((requestId, card) => {
      card.answer(null)
      this.emit({ type: 'question_resolved', sessionId: this.sessionId, requestId })
    }, match)
  }

  connectionEnded(): void {
    this.emitAll(this.children.release('Ended with the session process'), null)
  }

  async close(opts: { turnRunning: boolean }): Promise<void> {
    if (!this.conn) return
    this.takeBack()
    if (opts.turnRunning && this.conversation) this.conn.notify('session/cancel', { sessionId: this.conversation })
    if (this.canClose && this.conversation && !this.conn.isClosed) {
      await this.conn.request('session/close', { sessionId: this.conversation }, 2000).catch(() => {})
    }
    this.conn.close()
  }
}
