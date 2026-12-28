import { notSignedIn, type AdapterCapabilities, type ApprovalDecision, type ApprovalDetail, type NormalizedEvent, type PermissionPreset, type QuestionAnswer } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { realOs } from '../../os/real.js'
import { asObj, str } from '../../kernel/json-value.js'
import { agentTextOf } from '../contract/agent-text.js'
import { alwaysAllowKey } from '../always-allow.js'
import { bridgePath } from '../bridge-path.js'
import type { AgentSpawnSpec, CreateSessionOpts, EventSink, OpenedWith, SessionHandle } from '../contract.js'
import { Grants, type GrantQuery } from '../core/grants.js'
import { CoreSession } from '../core/ledger.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from '../core/seam.js'
import { conversationGone, type ToolStart } from '../core/tool-process.js'
import { fileEditDetail, lineDiff, type FileChange } from '../file-changes.js'
import { askRefused, CardIds, PendingCards } from '../session-kit.js'
import { followCentraluCalls } from '../tool-titles.js'
import { UnmappedTypes } from '../unmapped.js'
import { AcpConnection, AUTH_REQUIRED, METHOD_NOT_FOUND, NO_TIMEOUT_MS, RpcError, type RpcId } from './connection.js'
import { KNOWN_UPDATES } from './known-updates.js'
import { currentEffortOf, currentModelOf, effortOptionOf } from './models.js'
import { promptContent, type PromptBlock } from './prompt-content.js'
import { readToolCall, type AcpToolShape, type Refusal, type SignInWanted } from './profile.js'
import { KEPT_REPLAY_LINES, ReplayedHistory } from './history.js'
import type { HistoryMessage } from '../contract.js'
import { addTokens, NO_TOKENS } from '../token-usage.js'
import { AcpNormalizer, pathsOf, requestInput, tokenUsage } from './normalize.js'
import {
  InitializeResult,
  INITIALIZE_PARAMS,
  listAllPages,
  offers,
  OpenedSession,
  PromptResult,
  readUpdate,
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
  shape?: AcpToolShape
  signInWanted?: SignInWanted
  capabilities: Pick<AdapterCapabilities, 'instructionChannel' | 'subagentTool'>
  replays?: { keep(externalId: string, lines: HistoryMessage[]): void; drop(externalId: string, lines: HistoryMessage[]): void }
}

async function reportsAccess(init: InitializeResult, folder: string | undefined): Promise<{ additionalDirectories?: string[] }> {
  if (!folder || !offers(init.agentCapabilities?.sessionCapabilities?.additionalDirectories)) return {}
  return realOs().files.promises.mkdir(folder, { recursive: true }).then(
    () => ({ additionalDirectories: [folder] }),
    () => ({}),
  )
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

type FailureWords = Pick<AcpSessionDeps, 'label' | 'login' | 'shape'>

export function acpSignedOut(deps: FailureWords): Error {
  return deps.shape?.signedOut?.() ?? rpcError(notSignedIn({ label: deps.label, login: deps.login }), 'not_logged_in')
}

export function acpFailure(err: unknown, deps: FailureWords): Error {
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return acpSignedOut(deps)
  if (err instanceof RpcError) return rpcError(`${deps.label}: ${err.message}`, 'internal')
  return err instanceof Error ? err : new Error(String(err))
}

type Card = { callId: string; options: PermissionOption[]; edit: string[] | null; turn: Turn; answer(outcome: PermissionOutcome): void }

type QuestionCard = { callId: string; question: string; options: PermissionOption[]; answer(outcome: PermissionOutcome): void }

type Turn = {
  core: RunningTurn
  input: TurnInput
  sent: boolean
  cancelResent: boolean
  usedBefore: number | null
  used: number | null
  compacted: boolean
  costTotal: number | null
  refusal: Refusal | null
  denied: boolean
}

type ToolSettings = { model: string | null; effort: string | null }

const TREE_NOTE_MS = 2_000

const CANCELLED: PermissionOutcome = { outcome: { outcome: 'cancelled' } }

export class AcpSession extends CoreSession<AcpWire> implements SessionHandle {
  readonly updateSettings?: (settings: { model?: string | null; effort?: string | null }) => void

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

  respondApproval(requestId: string, decision: ApprovalDecision, _scope?: unknown, matcher?: string): boolean {
    return this.wire.respondApproval(requestId, decision, matcher)
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    return this.wire.answerQuestion(requestId, answers)
  }

  applyRules(matchers: readonly string[]): void {
    this.wire.grants.applyRules(matchers)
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
  readonly grants = new Grants('allow')
  readonly preset: PermissionPreset
  commands: { name: string; description?: string; argumentHint?: string }[] = []
  private io!: CoreIo
  private conn!: AcpConnection
  private conversation: string | null = null
  private readonly normalizer: AcpNormalizer
  private readonly unmapped: UnmappedTypes
  private readonly cards = new PendingCards<Card>()
  private readonly questions = new PendingCards<QuestionCard>()
  private readonly allowedEdits: { callId: string; paths: string[] }[] = []
  private readonly folded = new Map<string, string>()
  private readonly cardIds = new CardIds()
  private turn: Turn | null = null
  private replaying = false
  private replay: ReplayedHistory | null = null
  private keptReplay: HistoryMessage[] | null = null
  private keeping: Promise<void> = Promise.resolve()
  private lead: string | null = null
  private canClose = false
  private imagesInPrompt = false
  private readonly commandsRunning = new Set<string>()
  private treeClock: ReturnType<typeof setInterval> | null = null
  private lastUsed: number | null = null
  private costTotal: number | null = null
  private tokensSoFar = NO_TOKENS
  private costSoFar: number | null = null

  private opening: string | null = null
  private opened = false
  private openedSettings: ToolSettings | null = null
  private readonly current: ToolSettings = { model: null, effort: null }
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
    this.preset = opts.permissionPreset
    this.turns = {
      interruptEndsProcess: false,
      ...(deps.shape?.interruptForInput ? { interruptForInput: true } : {}),
    }
    this.launch = async () => deps.spec
    this.normalizer = new AcpNormalizer(opts.sessionId, deps.shape?.mcpCallOf)
    this.unmapped = new UnmappedTypes(deps.label, opts.sessionId, new Set([...KNOWN_UPDATES, ...(deps.shape?.ownNotifications ?? [])]))
    deps.signInWanted?.watch(() => this.signInWanted())
  }

  private signInWanted(): void {
    const conn = this.conn as AcpConnection | undefined
    if (!conn || conn.isClosed) return
    const error = this.signedOut()
    conn.failPending(error)
    if (this.opened) void conn.dispose(500)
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
      const init = InitializeResult.parse(await this.conn.request('initialize', INITIALIZE_PARAMS, 60_000))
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
        this.handleConfigOptions(opened.configOptions)
        this.costTotal = this.opts.runningCost?.last ?? null
        this.openedWith = this.opts.openedWith?.last ?? null
      } else {
        const opened = OpenedSession.parse(await this.conn.request('session/new', base, 120_000))
        if (!opened.sessionId) throw new Error(`${this.label} opened a session without an id`)
        this.conversation = opened.sessionId
        this.lead = this.deps.capabilities.instructionChannel === 'developer' ? null : (agentTextOf(this.opts, !!(this.opts.centraluTools && this.opts.centraluBridge)) ?? null)
        this.handleConfigOptions(opened.configOptions)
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

  startTurn(input: TurnInput, core: RunningTurn): void {
    const turn: Turn = { core, input, sent: false, cancelResent: false, usedBefore: this.lastUsed, used: null, compacted: false, costTotal: null, refusal: null, denied: false }
    this.turn = turn
    void this.prompt(turn)
  }

  private onStderrLine(line: string): void {
    const turn = this.turn
    const refusal = turn && !turn.refusal && !turn.core.stopAsked ? this.deps.shape?.refusalOf?.(line, this.conversation ?? '') : null
    if (!turn || !refusal) return
    turn.refusal = { ...refusal, words: `${this.label}'s model refused the turn: ${refusal.words}` }
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  private refusedEnding({ words, limit, resetLater }: Refusal, stopAsked: boolean): TurnEnding {
    const error = { code: 'internal' as const, message: words, retryable: false }
    if (stopAsked) return { how: 'failed', error, inputError: new Error(words) }
    return { how: 'failed', error: { ...error, data: limit }, inputError: new Error(words), ...(resetLater ? { resetLater: resetLater() } : {}) }
  }

  private async prompt(turn: Turn): Promise<void> {
    const { text, attachments } = turn.input
    while (this.settingsPending > 0) await this.settingsQueue
    const given: PromptBlock[] = attachments ? await promptContent(text, attachments, { cwd: this.opts.cwd, images: this.imagesInPrompt }) : [{ type: 'text', text }]
    const prompt: PromptBlock[] = this.lead ? [{ type: 'text', text: this.lead }, ...given] : given
    if (this.turn !== turn || this.conn.isClosed) return
    turn.sent = true
    this.io.inputAccepted(turn.input.id)
    this.lead = null
    let result: PromptResult
    try {
      const answer = this.conn.request('session/prompt', { sessionId: this.conversation, prompt }, NO_TIMEOUT_MS)
      if (turn.core.stopAsked) this.interrupt()
      result = PromptResult.parse(await answer)
    } catch (err) {
      if (turn.refusal) {
        turn.core.end(this.refusedEnding(turn.refusal, turn.core.stopAsked))
        return
      }
      const failure = err instanceof Error ? err : new Error(String(err))
      if (Reflect.get(failure, 'code') === 'not_logged_in') {
        turn.core.end({ how: 'failed', error: { code: 'not_logged_in', message: failure.message, retryable: false }, inputError: failure })
        return
      }
      const data = !turn.core.stopAsked && failure instanceof RpcError ? this.deps.shape?.failureOf?.(failure) : null
      const error = { code: 'internal' as const, message: `${this.label}: ${failure.message}`, retryable: true, ...(data ? { data } : {}) }
      turn.core.end({ how: 'failed', error, inputError: failure })
      return
    }
    turn.core.end(turn.refusal ? this.refusedEnding(turn.refusal, turn.core.stopAsked) : this.endingOf(result, turn), () => this.endEvents(result, turn))
  }

  private endingOf(result: PromptResult, turn: Turn): TurnEnding {
    switch (result.stopReason) {
      case 'cancelled':
        return turn.denied && !turn.core.stopAsked ? { how: 'complete' } : { how: 'interrupted' }
      case 'refusal':
        return { how: 'failed', error: { code: 'internal', message: `${this.label} refused to go on with this turn.`, retryable: true }, inputError: null }
      case 'max_tokens':
        return this.limitEnding('the reply reached its length limit')
      case 'max_turn_requests':
        return this.limitEnding('the turn reached its limit of steps')
      default:
        return { how: 'complete' }
    }
  }

  private limitEnding(what: string): TurnEnding {
    return { how: 'failed', error: { code: 'internal', message: `${this.label} stopped: ${what}.`, retryable: true }, inputError: null }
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
    if (result.stopReason === 'end_turn' && this.inferredCompaction(turn)) {
      events.push({ type: 'compaction', sessionId, failed: false, trigger: 'manual' })
    }
    return events
  }

  turnOver(why?: string): void {
    for (const e of why === undefined ? this.normalizer.endTurn() : this.normalizer.endTurn(why)) this.emit(e)
    this.stopTreeClock()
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
    if (!this.deps.infersCompaction || !turn.input.compact || turn.compacted) return false
    return turn.usedBefore !== null && turn.used !== null && turn.used < turn.usedBefore
  }

  interrupt(): void {
    const turn = this.turn
    if (turn && !turn.sent) {
      this.turn = null
      queueMicrotask(() => turn.core.end({ how: 'interrupted' }))
      return
    }
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== 'session/update') {
      this.unmapped.note(method)
      return
    }
    const read = readUpdate(params)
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
    if (read.sessionId !== this.conversation || this.replaying) return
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
          this.emit({ type: 'context_update', sessionId: this.sessionId, used: u.used, window: u.size, exactness: 'exact' })
          this.lastUsed = u.used
          if (turn) turn.used = u.used
        }
        if (turn && u.cost?.currency === 'USD') turn.costTotal = u.cost.amount
        return
      case 'tool_call':
      case 'tool_call_update':
        this.emitAll(this.normalizer.update({ ...this.foldEdit(this.readCall(u), u.sessionUpdate), sessionUpdate: u.sessionUpdate }), turn)
        return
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
      this.emit({ ...e, trigger: turn?.input.compact ? 'manual' : 'auto' })
    }
  }

  private resendLostCancel(): void {
    const turn = this.turn
    if (!turn?.sent || !turn.core.stopAsked || turn.cancelResent) return
    turn.cancelResent = true
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  private refused(callId: string): PermissionOutcome {
    this.normalizer.refuse(callId)
    return CANCELLED
  }

  private askable(turn: Turn | null): turn is Turn {
    return turn !== null && this.turn === turn && !turn.core.stopAsked && !turn.refusal
  }

  private async onRequest(_id: RpcId, method: string, params: unknown): Promise<unknown> {
    const turn = this.turn
    this.resendLostCancel()
    const accepted = this.deps.shape?.acceptedRequests?.[method]
    if (accepted && this.askable(turn)) return accepted
    if (method !== 'session/request_permission') {
      if (!accepted) this.emit(askRefused(this.sessionId, this.label, this.deps.shape?.ownRequests?.[method] ?? `sent ${method}`, params))
      throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
    const asked = RequestPermission.parse(params)
    const req = { ...asked, toolCall: this.readCall(asked.toolCall) }
    if (!this.askable(turn)) return this.refused(req.toolCall.toolCallId)
    if (this.deps.shape?.isQuestion?.(req)) return this.ask(req)
    const call = this.normalizer.call(req.toolCall)
    const detail = detailOf(call, this.opts.cwd)
    const edit = this.deps.shape?.editRunsAsNewCall && call.kind === 'edit' ? editPaths(call) : null
    const once = pick(req.options, 'allow_once')
    const granted = once !== undefined && this.grants.decide(this.grantQuery(detail, call)).grant === 'allow'
    if (!this.askable(turn)) return this.refused(req.toolCall.toolCallId)
    if (granted && once) {
      this.allowedEdit(call.toolCallId, edit)
      return selected(once)
    }
    const requestId = this.cardIds.next('acp-req')
    return new Promise<PermissionOutcome>((resolve) => {
      this.cards.set(requestId, { callId: req.toolCall.toolCallId, options: req.options, edit, turn, answer: resolve })
      this.emit({ type: 'approval_request', sessionId: this.sessionId, requestId, detail })
    })
  }

  private readCall<T extends ToolCallFields>(call: T): T {
    return readToolCall(this.deps.shape, call)
  }

  private allowedEdit(callId: string, paths: string[] | null): void {
    if (paths?.length) this.allowedEdits.push({ callId, paths })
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

  private ask(req: { toolCall: ToolCallFields; options: PermissionOption[] }): Promise<PermissionOutcome> {
    const requestId = this.cardIds.next('acp-question')
    const text = firstContentText(req.toolCall) || req.toolCall.title || `${this.label} asks`
    return new Promise<PermissionOutcome>((resolve) => {
      this.questions.set(requestId, { callId: req.toolCall.toolCallId, question: text, options: req.options, answer: resolve })
      this.emit({
        type: 'question_request',
        sessionId: this.sessionId,
        requestId,
        questions: [{ question: text, header: '', multiSelect: false, options: req.options.map((o) => ({ label: optionLabel(o), description: '' })) }],
      })
    })
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    const card = this.questions.take(requestId)
    if (!card) return false
    const chosen = answers.find((a) => a.question === card.question)?.answers[0] ?? answers[0]?.answers[0]
    const option = card.options.find((o) => optionLabel(o) === chosen)
    card.answer(option ? selected(option) : CANCELLED)
    this.emit({ type: 'question_resolved', sessionId: this.sessionId, requestId })
    return true
  }

  private grantQuery(detail: ApprovalDetail, call: ToolCallFields): GrantQuery {
    const mcp = this.deps.shape?.mcpCallOf?.(call)
    return { ownTool: centraluBridgeOf(this.opts) !== null && mcp?.vouched === true && mcp.server === CENTRALU_MCP_NAME, auto: this.preset === 'auto', alwaysAllowKey: alwaysAllowKey(detail) }
  }

  respondApproval(requestId: string, decision: ApprovalDecision, matcher?: string): boolean {
    const card = this.cards.take(requestId)
    if (!card) return false
    this.grants.answered(decision, matcher)
    const option = pick(card.options, decision === 'deny' ? 'reject_once' : 'allow_once')
    if (decision === 'deny' || !option) this.normalizer.refuse(card.callId)
    else this.allowedEdit(card.callId, card.edit)
    if (decision === 'deny') card.turn.denied = true
    card.answer(option ? selected(option) : CANCELLED)
    this.emit({ type: 'approval_resolved', sessionId: this.sessionId, requestId, decision })
    return true
  }

  releaseCards(): void {
    this.cards.release((requestId, card) => {
      this.normalizer.refuse(card.callId)
      card.answer(CANCELLED)
      this.emit({ type: 'approval_resolved', sessionId: this.sessionId, requestId, decision: 'deny' })
    })
    this.questions.release((requestId, card) => {
      card.answer(CANCELLED)
      this.emit({ type: 'question_resolved', sessionId: this.sessionId, requestId })
    })
  }

  async close(opts: { turnRunning: boolean }): Promise<void> {
    if (!this.conn) return
    if (opts.turnRunning && this.conversation) this.conn.notify('session/cancel', { sessionId: this.conversation })
    if (this.canClose && this.conversation && !this.conn.isClosed) {
      await this.conn.request('session/close', { sessionId: this.conversation }, 2000).catch(() => {})
    }
    this.conn.close()
  }
}


const optionLabel = (o: PermissionOption): string => o.name || o.optionId

function firstContentText(call: ToolCallFields): string {
  for (const c of call.content ?? []) if (c.type === 'content' && c.content?.type === 'text' && c.content.text) return c.content.text
  return ''
}

function pick(options: readonly PermissionOption[], kind: string): PermissionOption | undefined {
  return options.find((o) => o.kind === kind)
}

function selected(option: PermissionOption): PermissionOutcome {
  return { outcome: { outcome: 'selected', optionId: option.optionId } }
}

function editPaths(call: ToolCallFields): string[] {
  const input = asObj(call.rawInput)
  return [...new Set([...pathsOf(call), ...[str(input.filePath), str(input.path), str(input.file_path)].filter(Boolean)])]
}

export function detailOf(call: ToolCallFields, cwd: string): ApprovalDetail {
  const input = asObj(call.rawInput)
  if (call.kind === 'execute') return { kind: 'command', command: str(input.command) || call.title || '', cwd: str(input.cwd) || cwd }
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') {
    const diffs: FileChange[] = (call.content ?? []).flatMap((c) => (c.type === 'diff' && c.path ? [{ path: c.path, diff: lineDiff(c.oldText, c.newText) }] : []))
    const changes = diffs.length ? diffs : editPaths(call).map((path) => ({ path, diff: str(input.content) || str(input.newString) || str(input.new_string) }))
    return fileEditDetail(call.kind === 'delete' ? changes.map((c) => ({ ...c, change: 'delete' as const })) : changes)
  }
  return { kind: 'other', raw: JSON.stringify({ title: call.title, kind: call.kind, input: call.rawInput }).slice(0, 2000) }
}
