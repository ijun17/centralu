import { isAbsolute, join } from 'node:path'
import { notSignedIn, type AdapterCapabilities, type ApprovalDecision, type ApprovalDetail, type NormalizedEvent, type PermissionPreset, type QuestionAnswer } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../../apps/contract.js'
import { rpcError } from '../../rpc-error.js'
import { asObj, str } from '../../json-value.js'
import { agentTextOf, leadingText } from '../../sessions/agent-text.js'
import { alwaysAllowKey } from '../always-allow.js'
import { bridgePath } from '../bridge-path.js'
import type { AgentSpawnSpec, CreateSessionOpts, EventSink, SessionHandle } from '../contract.js'
import { Grants, type GrantQuery } from '../core/grants.js'
import { CoreSession } from '../core/ledger.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from '../core/seam.js'
import type { ToolStart } from '../core/tool-process.js'
import { fileEditDetail, lineDiff, type FileChange } from '../file-changes.js'
import { CardIds, PendingCards } from '../session-kit.js'
import { UnmappedTypes } from '../unmapped.js'
import { AcpConnection, AUTH_REQUIRED, METHOD_NOT_FOUND, NOT_FOUND_CODES, NO_TIMEOUT_MS, RpcError, type RpcId } from './connection.js'
import { KNOWN_UPDATES } from './known-updates.js'
import { effortOptionOf, modelOptionOf } from './models.js'
import { promptContent, type PromptBlock } from './prompt-content.js'
import { readToolCall, type AcpToolShape, type SignInWanted } from './profile.js'
import { KEPT_REPLAY_LINES, ReplayedHistory } from './history.js'
import type { HistoryMessage } from '../contract.js'
import { addTokens, NO_TOKENS } from '../token-usage.js'
import { AcpNormalizer, pathsOf, requestInput, tokenUsage } from './normalize.js'
import {
  blockText,
  InitializeResult,
  INITIALIZE_PARAMS,
  LIST_PAGES,
  offers,
  OpenedSession,
  PromptResult,
  readUpdate,
  SessionList,
  RequestPermission,
  type ConfigOption,
  type PermissionOption,
  type PermissionOutcome,
  type ToolCallFields,
} from './wire.js'

/**
 * One Centralu session on one ACP agent process (docs/plans/acp-adapter.md §3–§5): the ACP wire on the session core
 * (docs/plans/session-core.md §7.2 PR 5). The wire does the handshake, opening the conversation (new or load), the prompt,
 * cancel and approvals; the core (`core/ledger.ts`) queues input (one prompt at a time), keeps the receipts, the Stop's
 * timer, the exit (crash or asleep) and the process.
 */

export type AcpSessionDeps = {
  /** The tool's name in host.log lines and messages */
  label: string
  /** How to install the tool (`AcpProfile.descriptor.install`) */
  install?: string
  /** How to sign in from a terminal (`AcpProfile.descriptor.login`) */
  login: string
  /** The agent's process: what to start (`AcpProfile.launch`), and from where (the keeper's source, or this host's spawn) */
  spec: AgentSpawnSpec
  start: Omit<ToolStart, 'sessionId'>
  /** The CLI version when the agent does not say it (`agentInfo.version`) */
  version: () => Promise<string | null>
  /** How long a Stop may wait for the agent's `cancelled` before the person hears it has not taken effect */
  stopConfirmMs: number
  /** Which of Centralu's own tools a call is, or null (`AcpProfile.centraluToolOf`) */
  centraluToolOf?: (call: ToolCallFields) => string | null
  /**
   * The tool's `/compact` compacts without the agent advertising it and leaves no protocol frame (OpenCode 1.19.4, measured), so
   * the one boundary known is Centralu's own compact turn: ended `end_turn` with a context reading smaller than the one before
   * it (§5.6, owner 2026-10-26). It is also what makes Centralu send that `/compact` at all (`AcpSession.compactCommand`)
   */
  infersCompaction?: boolean
  /** Where this tool's ACP differs from the common shape (`AcpProfile.shape`) */
  shape?: AcpToolShape
  /** The agent asking for a browser sign-in in this session's process (`AcpProfile.launch`), removed with the session */
  signInWanted?: SignInWanted
  /** How the tool is told Centralu's tool instructions (`AcpProfile.capabilities`) */
  capabilities: Pick<AdapterCapabilities, 'instructionChannel' | 'subagentTool'>
  /** Its role text leads a new conversation's first prompt (`AcpProfile.rolePrompt`) */
  rolePrompt?: boolean
  /** Where the replay of this session's load is kept as the conversation's lines, and dropped at its end (`AcpAdapter.readExternalHistory`) */
  replays?: { keep(externalId: string, lines: HistoryMessage[]): void; drop(externalId: string, lines: HistoryMessage[]): void }
}

/**
 * Centralu's own tools, and the attached apps through its `app` tool (#2231), by the same stdio bridge Codex starts (§6).
 * The bridge answers `initialize` with the tool instructions only for a tool that shows a server's (`server`)
 */
export function acpMcpServers(opts: CreateSessionOpts, capabilities: AcpSessionDeps['capabilities']): unknown[] {
  const bridge = opts.centraluBridge
  if (!opts.centraluTools || !bridge) return []
  const instructions = capabilities.instructionChannel === 'server' ? agentTextOf(opts, capabilities.subagentTool).tools : undefined
  return [
    {
      name: CENTRALU_MCP_NAME,
      command: process.execPath,
      args: [bridgePath()],
      env: [
        { name: 'CC_HOST_URL', value: bridge.url },
        { name: 'CC_BRIDGE_TOKEN', value: bridge.token },
        { name: 'CC_SESSION_ID', value: opts.sessionId },
        ...(instructions ? [{ name: 'CC_BRIDGE_INSTRUCTIONS', value: instructions }] : []),
      ],
    },
  ]
}

type FailureWords = Pick<AcpSessionDeps, 'label' | 'login' | 'shape'>

/** Not signed in, in the tool line's words; the tool's own error when Centralu signs it in */
export function acpSignedOut(deps: FailureWords): Error {
  return deps.shape?.signedOut?.() ?? rpcError(notSignedIn({ label: deps.label, login: deps.login }), 'not_logged_in')
}

/** What the agent refused, as the host reads it: "authenticate first" is not signed in, any other refusal is in the agent's words */
export function acpFailure(err: unknown, deps: FailureWords): Error {
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return acpSignedOut(deps)
  if (err instanceof RpcError) return rpcError(`${deps.label}: ${err.message}`, 'internal')
  return err instanceof Error ? err : new Error(String(err))
}

/** `edit`: the asked call is an edit whose run may come as a new call (`AcpToolShape.editRunsAsNewCall`), with its files */
type Card = { callId: string; options: PermissionOption[]; edit: string[] | null; answer(outcome: PermissionOutcome): void }

/** A question the agent asked through a permission request (`AcpToolShape.isQuestion`): one option per answer */
type QuestionCard = { callId: string; question: string; options: PermissionOption[]; answer(outcome: PermissionOutcome): void }

/**
 * One prompt and what was asked of it. Each turn has its own: a Stop belongs to the turn it was pressed in (`core.stopAsked`),
 * so a cancel the agent answers late can never end the next one.
 */
type Turn = {
  core: RunningTurn
  input: TurnInput
  /** Its `session/prompt` is written: until then a Stop has nothing to cancel */
  sent: boolean
  cancelResent: boolean
  /** The context reading before this turn, and the last one in it (`usage_update.used`) */
  usedBefore: number | null
  used: number | null
  /** The agent said a compaction in this turn with protocol frames */
  compacted: boolean
  /** The session's running cost the agent last said in this turn (`usage_update.cost`, a total) */
  costTotal: number | null
  /** The provider refused this turn (`AcpToolShape.refusalOf`): the tool was cancelled, and the turn ends so when it answers */
  refusal: string | null
  /** The text the agent answered with in this turn (`agent_message_chunk`s joined), for `AcpToolShape.refusalIn` */
  answer: string
}

/** While a command runs, how often its process tree is noted (`AgentProcess.noteTree`): a shell it starts may be late */
const TREE_NOTE_MS = 2_000

const CANCELLED: PermissionOutcome = { outcome: { outcome: 'cancelled' } }

export class AcpSession extends CoreSession<AcpWire> implements SessionHandle {
  readonly updateSettings?: (settings: {
    model?: string | null
    effort?: string | null
    verbosity?: string | null
    permissionPreset?: PermissionPreset
  }) => void

  constructor(
    private readonly opts: CreateSessionOpts,
    emit: EventSink,
    deps: AcpSessionDeps,
  ) {
    super(
      { sessionId: opts.sessionId, resumeExternalId: opts.resumeExternalId ?? null, start: deps.start, stopConfirmMs: deps.stopConfirmMs },
      emit,
      new AcpWire(opts, deps),
    )
    if (deps.shape?.supportsModelOption) {
      this.updateSettings = (s) => this.wire.updateSettings(s)
    }
  }

  takeOpenedSettings(): { model: string | null; effort: string | null } | null {
    return this.wire.takeOpenedSettings()
  }

  /**
   * The Stop also stops this session's app calls, a card standing for one included, with or without a turn running: an ACP agent
   * reaches apps through the bridge's `app` tool since #2231, and the agent sends no cancellation to it. As on Claude and Codex
   */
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

  setPermissionPreset(preset: PermissionPreset): void {
    this.wire.preset = preset
  }

  async listCommands(): Promise<{ name: string; description?: string; argumentHint?: string }[]> {
    return this.wire.commands
  }

  /**
   * `/compact` when this agent compacts on it, else null: Centralu then neither compacts the session at a break nor takes
   * `compact_self` (§5.6). A bare `/compact` sent to an agent without the command is an ordinary prompt to its model, which
   * compacts nothing (Antigravity 1.4.3 advertises only plan, logout and usage; Cursor's model answered it with a summary).
   * The focus line is not passed: no ACP agent measured takes one.
   */
  compactCommand(): string | null {
    return this.wire.compacts() ? '/compact' : null
  }

  override async dispose(): Promise<void> {
    try {
      await super.dispose()
    } finally {
      // The app attachment closes with the handle: no app is called in the name of a session with no handle
      this.opts.apps?.close()
      this.wire.dropReplay()
      await this.wire.removeSignInWatch()
    }
  }
}

class AcpWire implements ToolWire {
  readonly label: string
  readonly install?: string
  /** ACP runs one prompt at a time (§5.4); a cancel ends the turn with `cancelled`, so the Stop's timer applies */
  readonly turns: ToolWire['turns']
  readonly launch: ToolWire['launch']
  /** ACP's `auto` allows (`core/grants.ts`) */
  readonly grants = new Grants('allow')
  preset: PermissionPreset
  commands: { name: string; description?: string; argumentHint?: string }[] = []
  private io!: CoreIo
  private conn!: AcpConnection
  /** The ACP session the conversation is on this process: the one every frame names */
  private conversation: string | null = null
  private readonly normalizer: AcpNormalizer
  private readonly unmapped: UnmappedTypes
  private readonly cards = new PendingCards<Card>()
  private readonly questions = new PendingCards<QuestionCard>()
  /** Edits allowed this turn whose run has not come yet, oldest first, and the new calls folded into them (`editRunsAsNewCall`) */
  private readonly allowedEdits: { callId: string; paths: string[] }[] = []
  private readonly folded = new Map<string, string>()
  private readonly cardIds = new CardIds()
  private turn: Turn | null = null
  /** While `session/load` is answered, every update is the replay of the conversation, not this turn (§4.3) */
  private replaying = false
  /** That replay, read as the conversation's lines, for an import or a catch-up to take with no process of its own */
  private replay: ReplayedHistory | null = null
  /** The lines this process kept of it: a later process of the session keeps its own, which this one's end leaves */
  private keptReplay: HistoryMessage[] | null = null
  private canClose = false
  /** The agent takes image content in a prompt (`initialize`'s `promptCapabilities.image`); without it every attachment goes by path */
  private imagesInPrompt = false
  /** The block a conversation's first prompt is led by (`leadingText`) until the agent takes one; one it loads with words holds it */
  private leading: string | undefined
  /** Commands running now, by call id, and the clock that notes the tree while any runs */
  private readonly commandsRunning = new Set<string>()
  private treeClock: ReturnType<typeof setInterval> | null = null
  /** The last context reading taken, for the compact turn's comparison */
  private lastUsed: number | null = null
  /** The session's running cost as last read at a turn's end: a turn's own cost is what it adds (OpenCode sends the total) */
  private costTotal: number | null = null
  /** What this process's turns have used, added up: `usage_update.tokens` is a running reading, and ACP reports each turn's alone */
  private tokensSoFar = NO_TOKENS
  /** The turns' costs added up (null until one is known): the cost of the running reading */
  private costSoFar: number | null = null

  /** The conversation `session/load` or `session/resume` is opening: its commands come during the replay (measured, Antigravity 1.4.3) */
  private opening: string | null = null
  /** This process's conversation is open (`open` answered): until then a failed open ends the process, after it the wire does */
  private opened = false
  private openedSettings: { model: string | null; effort: string | null } | null = null
  private currentModel: string | null = null
  private currentEffort: string | null = null
  private effortConfigId = 'thought_level'
  private settingsQueue = Promise.resolve()
  // Picks asked of `settingsQueue` and not yet answered: with none, a message's prompt goes out in the send's own tick,
  // so an ordinary message waits on nothing and a Stop right after it reaches the agent as a cancel
  private settingsPending = 0
  /** A field whose last pick the agent refused or never answered, since the record was last put back (`putBackSettings`) */
  private refusedSincePutBack = { model: false, effort: false }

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
    this.normalizer = new AcpNormalizer(opts.sessionId, deps.label)
    this.unmapped = new UnmappedTypes(deps.label, opts.sessionId, KNOWN_UPDATES)
    deps.signInWanted?.watch(() => this.signInWanted())
  }

  /**
   * The agent wants an interactive sign-in inside this session's process (`SignInWanted`): it would wait for a browser
   * nobody asked for, and `session/new` would end in "No response" two minutes later with the tool still said ready. What
   * it was asked fails at once as not signed in, which notes the tool signed out, so its line offers Sign in
   * (`AcpToolShape.signedOut`). While the conversation opens, the failed open ends the process (the adapter's, or the
   * relaunch's); once open (a prompt, or idle), the process is ended here, and the next message starts a new one
   */
  private signInWanted(): void {
    const conn = this.conn as AcpConnection | undefined
    if (!conn || conn.isClosed) return
    const error = this.signedOut()
    conn.failPending(error)
    if (this.opened) void conn.dispose(500)
  }

  /** The session's end: the replay its load kept, if nothing took it, goes with it */
  dropReplay(): void {
    if (this.conversation && this.keptReplay) this.deps.replays?.drop(this.conversation, this.keptReplay)
    this.keptReplay = null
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

  private updateEffortId(options: readonly ConfigOption[]): void {
    const thought = effortOptionOf(options)
    if (thought?.id) this.effortConfigId = thought.id
  }

  private handleConfigOptions(options: readonly ConfigOption[]): void {
    this.updateEffortId(options)
    if (this.deps.shape?.supportsModelOption) {
      const currentModel = modelOptionOf(options)?.currentValue
      const currentEffort = effortOptionOf(options)?.currentValue
      if (typeof currentModel === 'string') this.currentModel = currentModel
      if (typeof currentEffort === 'string') this.currentEffort = currentEffort
      if (this.currentModel !== null || this.currentEffort !== null) {
        this.openedSettings = {
          model: this.currentModel,
          effort: this.currentEffort,
        }
      }
      this.deps.shape.onConfigOptions?.(options)
    }
  }

  private async setConfigOption(configId: string, value: string): Promise<boolean> {
    if (!this.conversation) return false
    try {
      await this.conn.request('session/set_config_option', {
        sessionId: this.conversation,
        configId,
        value,
      }, 20_000)
      return true
    } catch (err) {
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
        if (settings.model) {
          const ok = await this.setConfigOption('model', settings.model)
          // A later pick of the same field that the agent takes says what the session runs: nothing is left to put back
          this.refusedSincePutBack.model = !ok
          if (ok) {
            this.currentModel = settings.model
            this.openedSettings = {
              model: this.currentModel,
              effort: this.currentEffort,
            }
          }
        }
        if (settings.effort) {
          const ok = await this.setConfigOption(this.effortConfigId, settings.effort)
          this.refusedSincePutBack.effort = !ok
          if (ok) {
            this.currentEffort = settings.effort
            this.openedSettings = {
              model: this.currentModel,
              effort: this.currentEffort,
            }
          }
        }
        // Only at the queue's tail: a pick still queued may yet be taken, and putting back before it would undo it on screen
        if (this.settingsPending === 1 && (this.refusedSincePutBack.model || this.refusedSincePutBack.effort)) {
          this.refusedSincePutBack = { model: false, effort: false }
          this.putBackSettings()
        }
      })
      .catch(() => {})
      .finally(() => this.settingsPending--)
  }

  /**
   * A pick the agent refused or never answered (a project's own providers can make the menu offer what this session lacks):
   * the record goes back to what the session runs, as an opened session's does, so the screen never names a model the turns
   * do not run on. The host takes only the fields that differ from its record (`recordToolSettings`): the one that failed,
   * as the one that was taken already reads what the session runs. No verbosity is an ACP setting, and no speed is sent
   */
  private putBackSettings(): void {
    if (this.currentModel === null && this.currentEffort === null) return
    this.emit({ type: 'settings_changed', sessionId: this.sessionId, model: this.currentModel, effort: this.currentEffort, verbosity: null, by: 'tool' })
  }

  async open(io: CoreIo, resume: { externalId: string } | null): Promise<{ externalId: string | null }> {
    this.io = io
    this.opened = false
    // The process's exit is the core's (it watches the process); the connection only fails what it had asked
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
      const base = { cwd: this.opts.cwd, mcpServers: this.mcpServers(), ...(meta ? { _meta: meta } : {}) }
      if (resume) {
        const caps = init.agentCapabilities
        const method = caps?.loadSession ? 'session/load' : offers(caps?.sessionCapabilities?.resume) ? 'session/resume' : null
        if (!method) throw rpcError(`${this.label} cannot reopen a conversation`, 'session_not_found')
        this.replaying = method === 'session/load'
        this.replay = this.replaying && this.deps.replays ? new ReplayedHistory(this.label, this.deps.shape) : null
        this.opening = resume.externalId
        let opened: OpenedSession | null = null
        try {
          opened = OpenedSession.parse((await this.conn.request(method, { ...base, sessionId: resume.externalId }, 150_000)) ?? {})
        } catch (err) {
          // Not the replay of a load any more: the list below is a call of its own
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
          // Opened and never prompted (a restart before the first message): nothing holds the block yet
          if (this.keptReplay.length === 0) this.leading = this.leadingText()
        }
        this.replay = null
        if (opened?.configOptions) {
          this.handleConfigOptions(opened.configOptions)
        }
        this.costTotal = this.opts.runningCost?.last ?? null
      } else {
        const opened = OpenedSession.parse(await this.conn.request('session/new', base, 120_000))
        if (!opened.sessionId) throw new Error(`${this.label} opened a session without an id`)
        this.conversation = opened.sessionId
        this.leading = this.leadingText()
        if (opened.configOptions) {
          this.handleConfigOptions(opened.configOptions)
        }
        this.costTotal = 0
        this.opts.runningCost?.keep(0)
      }
      if (this.deps.shape?.supportsModelOption) {
        if (this.opts.model) {
          const ok = await this.setConfigOption('model', this.opts.model)
          if (ok) {
            this.currentModel = this.opts.model
            this.openedSettings = { model: this.currentModel, effort: this.currentEffort }
          }
        }
        if (this.opts.effort) {
          const ok = await this.setConfigOption(this.effortConfigId, this.opts.effort)
          if (ok) {
            this.currentEffort = this.opts.effort
            this.openedSettings = { model: this.currentModel, effort: this.currentEffort }
          }
        }
      }
      this.opened = true
      return { externalId: this.conversation }
    } catch (err) {
      throw this.openError(err)
    }
  }

  /**
   * A refused load, read for what it means (#1676). Cursor keeps a conversation only once a model turn has run, and refuses the
   * rest as `-32602 Invalid params` though the call is right (measured, 2026.10.22): so the code says nothing. When the agent
   * lists its conversations, one it does not list is gone, said as `conversation_gone` for the host to answer as it does for any
   * tool's missing conversation; otherwise the agent's own error stands
   */
  private async goneOr(err: unknown, id: string, canList: boolean): Promise<unknown> {
    if (!(err instanceof RpcError) || !NOT_FOUND_CODES.includes(err.code) || !canList) return err
    try {
      let cursor: string | undefined
      for (let page = 0; page < LIST_PAGES; page++) {
        const listed = SessionList.parse(await this.conn.request('session/list', { cwd: this.opts.cwd, ...(cursor ? { cursor } : {}) }, 20_000))
        if (listed.sessions.some((s) => s.sessionId === id)) return err
        if (!listed.nextCursor) return rpcError(`${this.label} has no record of this conversation`, 'conversation_gone')
        cursor = listed.nextCursor
      }
    } catch {
      // Not asked, or not answered: the agent's own error stands
    }
    return err
  }

  private signedOut(): Error {
    return acpSignedOut(this.deps)
  }

  private openError(err: unknown): Error {
    return acpFailure(err, this.deps)
  }

  private leadingText(): string | undefined {
    return leadingText(this.opts, this.deps.capabilities, !!this.deps.rolePrompt)
  }

  private mcpServers(): unknown[] {
    return acpMcpServers(this.opts, this.deps.capabilities)
  }

  startTurn(input: TurnInput, core: RunningTurn): void {
    const turn: Turn = { core, input, sent: false, cancelResent: false, usedBefore: this.lastUsed, used: null, compacted: false, costTotal: null, refusal: null, answer: '' }
    this.turn = turn
    // `session/prompt` has no earlier answer: the write is the nearest the agent says it took the input (§2.3)
    this.io.inputAccepted(input.id)
    void this.prompt(turn)
  }

  /**
   * The provider refused the running turn and the tool only retries (`AcpToolShape.refusalOf`): the tool is cancelled so it
   * stops retrying, and the turn ends as refused when it answers, as a Stop does, so the next input never meets a turn still
   * unwinding
   */
  private onStderrLine(line: string): void {
    const turn = this.turn
    // Not for a turn the person already stopped: their Stop is what it ends as
    const words = turn && !turn.refusal && !turn.core.stopAsked ? this.deps.shape?.refusalOf?.(line, this.conversation ?? '') : null
    if (!turn || !words) return
    turn.refusal = `${this.label}'s model refused the turn: ${words}`
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  private refusedEnding(message: string): TurnEnding {
    return { how: 'failed', error: { code: 'internal', message, retryable: false }, inputError: new Error(message) }
  }

  private async prompt(turn: Turn): Promise<void> {
    const { text, attachments } = turn.input
    // Every pick made before the prompt goes is the turn's, one made while it waited included: the prompt would otherwise
    // overtake its `set_config_option`
    while (this.settingsPending > 0) await this.settingsQueue
    const content: PromptBlock[] = attachments ? await promptContent(text, attachments, { cwd: this.opts.cwd, images: this.imagesInPrompt }) : [{ type: 'text', text }]
    // A Stop pressed while those were awaited ended the turn (`interrupt`): its prompt is never sent
    if (turn.core.stopAsked) return
    // A slash command is the tool's only when it comes first
    const led = text.startsWith('/') ? undefined : this.leading
    const prompt: PromptBlock[] = led ? [{ type: 'text', text: led }, ...content] : content
    if (led) this.leading = undefined
    turn.sent = true
    let result: PromptResult
    try {
      result = PromptResult.parse(await this.conn.request('session/prompt', { sessionId: this.conversation, prompt }, NO_TIMEOUT_MS))
    } catch (err) {
      // It may never have reached the conversation: sent twice costs less than a role lost
      if (led) this.leading = led
      if (turn.refusal) {
        turn.core.end(this.refusedEnding(turn.refusal))
        return
      }
      const failure = err instanceof Error ? err : new Error(String(err))
      // Not signed in (`signInWanted`): said as such, so the screen offers the sign-in rather than a retry
      if (Reflect.get(failure, 'code') === 'not_logged_in') {
        turn.core.end({ how: 'failed', error: { code: 'not_logged_in', message: failure.message, retryable: false }, inputError: failure })
        return
      }
      turn.core.end({ how: 'failed', error: { code: 'internal', message: `${this.label}: ${failure.message}`, retryable: true }, inputError: failure })
      return
    }
    // A refusal said as the answer itself, with a finished turn and no error (`AcpToolShape.refusalIn`)
    const said = !turn.refusal && result.stopReason === 'end_turn' && !turn.core.stopAsked ? this.deps.shape?.refusalIn?.(turn.answer) : null
    if (said) turn.refusal = `${this.label}'s model refused the turn: ${said}`
    turn.core.end(turn.refusal ? this.refusedEnding(turn.refusal) : this.endingOf(result), () => this.endEvents(result, turn))
  }

  private endingOf(result: PromptResult): TurnEnding {
    switch (result.stopReason) {
      case 'cancelled':
        return { how: 'interrupted' }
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

  /** A limit the tool stopped at ends the turn as a retryable error, as a refusal does (#1654, Q7) */
  private limitEnding(what: string): TurnEnding {
    return { how: 'failed', error: { code: 'internal', message: `${this.label} stopped: ${what}.`, retryable: true }, inputError: null }
  }

  /** The turn's usage and an inferred compaction, before the core's own ending event */
  private endEvents(result: PromptResult, turn: Turn): NormalizedEvent[] {
    const sessionId = this.sessionId
    const events: NormalizedEvent[] = []
    const turnTokens = tokenUsage(result)
    // A turn with no usage reports no cost: its spend stays in the total and is said with the next turn that reports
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

  /**
   * A command the tool runs may start helpers in a group of their own (Cursor's shell, measured on macOS), which outlive
   * the tool if it is killed: its tree is noted while a command runs, so they are ended with it (`noteTree`)
   */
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

  /** What this turn added to the conversation's running cost, once a total from before it is known (`CreateSessionOpts.runningCost`); null otherwise */
  private turnCost(turn: Turn): number | null {
    if (turn.costTotal === null) return null
    const before = this.costTotal
    this.costTotal = turn.costTotal
    this.opts.runningCost?.keep(turn.costTotal)
    return before === null || turn.costTotal < before ? null : turn.costTotal - before
  }

  /** Whether the agent compacts on `/compact`: it advertises the command, or the profile measured that it does without saying so */
  compacts(): boolean {
    return this.deps.infersCompaction === true || this.commands.some((c) => c.name.replace(/^\//, '') === 'compact')
  }

  /** Centralu's own compact turn, with no protocol frame for it, whose reading went down (§5.6) */
  private inferredCompaction(turn: Turn): boolean {
    if (!this.deps.infersCompaction || !turn.input.compact || turn.compacted) return false
    return turn.usedBefore !== null && turn.used !== null && turn.used < turn.usedBefore
  }

  /** ACP's Stop: `session/cancel`; after it the core answers every open permission `cancelled` (measured: the agent withdraws none) */
  interrupt(): void {
    const turn = this.turn
    if (turn && !turn.sent) {
      // Its prompt still waits (for a pick, or its files): there is nothing to cancel, so the turn ends now rather than when
      // the wait does, 20 s for a pick the agent does not answer. After the core has set its Stop timer, which the end clears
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
    // The commands are the process's, not the conversation's history: the ones said during a load's replay are kept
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
        // Measured: a cancelled turn reads `used: 0` just before it ends, and the next turn reads the real size again. A share above 1 is a misread field (#1654)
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
      case 'agent_message_chunk':
        if (turn) turn.answer += blockText(u.content)
        this.emitAll(this.normalizer.update(u), turn)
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

  /**
   * A cancel that reached the agent before its turn had begun is lost (ACP's cancel is a notification, answered by nothing
   * but the turn's end): the turn going on after it, by an update or by a question, gets the cancel once more
   */
  private resendLostCancel(): void {
    const turn = this.turn
    if (!turn?.core.stopAsked || turn.cancelResent) return
    turn.cancelResent = true
    this.conn.notify('session/cancel', { sessionId: this.conversation })
  }

  /** Answers a question cancelled, and remembers the call did not run as asked */
  private refused(callId: string): PermissionOutcome {
    this.normalizer.refuse(callId)
    return CANCELLED
  }

  /** Whether a question asked now belongs to a turn that still runs: none after Stop or a refusal (both cancelled), after the turn's end or the close */
  private askable(turn: Turn | null): boolean {
    return turn !== null && this.turn === turn && !turn.core.stopAsked && !turn.refusal
  }

  private async onRequest(_id: RpcId, method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') {
      this.unmapped.note(method)
      throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
    const asked = RequestPermission.parse(params)
    const req = { ...asked, toolCall: this.readCall(asked.toolCall) }
    const turn = this.turn
    this.resendLostCancel()
    if (!this.askable(turn)) return this.refused(req.toolCall.toolCallId)
    // A question is the person's to answer under every preset: never an approval, never answered without them
    if (this.deps.shape?.isQuestion?.(req)) return this.ask(req)
    const call = this.normalizer.call(req.toolCall, true)
    const detail = detailOf(call, this.opts.cwd)
    const edit = this.deps.shape?.editRunsAsNewCall && call.kind === 'edit' ? editPaths(call) : null
    const once = pick(req.options, 'allow_once')
    const granted = once !== undefined && (await this.grants.decide(this.grantQuery(detail, call))).grant === 'allow'
    // Stop, or the turn's end, may have come while the folder was being checked
    if (!this.askable(turn)) return this.refused(req.toolCall.toolCallId)
    if (granted && once) {
      this.allowedEdit(call.toolCallId, edit)
      return selected(once)
    }
    const requestId = this.cardIds.next('acp-req')
    return new Promise<PermissionOutcome>((resolve) => {
      this.cards.set(requestId, { callId: req.toolCall.toolCallId, options: req.options, edit, answer: resolve })
      this.emit({ type: 'approval_request', sessionId: this.sessionId, requestId, detail })
    })
  }

  private readCall<T extends ToolCallFields>(call: T): T {
    return readToolCall(this.deps.shape, call)
  }

  /** An edit was allowed: its run, if it comes as a new call, is folded into this one (`editRunsAsNewCall`) */
  private allowedEdit(callId: string, paths: string[] | null): void {
    if (paths?.length) this.allowedEdits.push({ callId, paths })
  }

  /**
   * A new edit call whose file is one an allowed edit names is that edit's run (Antigravity 1.4.3: `<session>:<n>`,
   * "Running edit_file", after the asked call's `allow`): it is said under the asked call's id, so the card the person
   * answered ends as the edit did. The asked call's own late `failed` ("approved but never executed") then finds it ended
   */
  private foldEdit(u: ToolCallFields, kind: 'tool_call' | 'tool_call_update'): ToolCallFields {
    const into = this.folded.get(u.toolCallId)
    if (into) return { ...u, toolCallId: into }
    // An allowed edit that ended with no run of its own (the agent said it failed) waits for none: a later edit of the
    // same file is folded into its own asked call, not into this ended one
    if (u.status === 'completed' || u.status === 'failed') {
      const at = this.allowedEdits.findIndex((a) => a.callId === u.toolCallId)
      if (at >= 0) this.allowedEdits.splice(at, 1)
    }
    // A run is said running or ended; a `pending` call is another edit about to be asked, never a run
    if (kind !== 'tool_call' || u.kind !== 'edit' || u.status === 'pending' || this.allowedEdits.length === 0) return u
    const paths = editPaths(u)
    const at = this.allowedEdits.findIndex((a) => a.paths.some((p) => paths.includes(p)))
    const allowed = at < 0 ? undefined : this.allowedEdits.splice(at, 1)[0]
    if (!allowed) return u
    this.folded.set(u.toolCallId, allowed.callId)
    return { ...u, toolCallId: allowed.callId }
  }

  /**
   * A question the agent asked as a permission request (Antigravity's `interaction_*`, from its binary: one option per
   * answer, `reject_once` only for a "deny"): Centralu's question card, with the options' names as the answers. The answer
   * picks the option of that name; anything else is answered `cancelled`, which the agent takes as no answer
   */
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

  /** The call as the decision order reads it (`core/grants.ts`): `auto`, Centralu's own tool, an `edits` grant inside the folder, or a rule the person saved */
  private grantQuery(detail: ApprovalDetail, call: ToolCallFields): GrantQuery {
    // An edit only: a delete or a move is not one (`edit-grant.ts`), and a move's destination is not in its paths
    const edit = this.preset === 'edits' && call.kind === 'edit' && detail.kind === 'file_edit'
    return {
      ownTool: Boolean(this.deps.centraluToolOf?.(call)),
      auto: this.preset === 'auto',
      alwaysAllowKey: alwaysAllowKey(detail),
      edit: edit ? { folder: this.opts.cwd, paths: editPaths(call).map((p) => (isAbsolute(p) ? p : join(this.opts.cwd, p))) } : null,
    }
  }

  respondApproval(requestId: string, decision: ApprovalDecision, matcher?: string): boolean {
    const card = this.cards.take(requestId)
    if (!card) return false
    // "Always" stays Centralu's rule: passing `allow_always` on would write it into the tool's own allowlist (§5.3)
    this.grants.answered(decision, matcher)
    const option = pick(card.options, decision === 'deny' ? 'reject_once' : 'allow_once')
    if (decision === 'deny' || !option) this.normalizer.refuse(card.callId)
    else this.allowedEdit(card.callId, card.edit)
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
    // The core stops the process next: its exit is ours, so the connection fails what it asked as cancelled, not as a crash
    this.conn.close()
  }
}


const optionLabel = (o: PermissionOption): string => o.name || o.optionId

/** The text a call's first content block says (a question's wording, when the agent puts it there) */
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

/** The approval card for an ACP tool call, by its kind (the request carries the call, measured on OpenCode 1.19.4) */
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
