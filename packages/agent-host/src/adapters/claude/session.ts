import { query, type SettingSource } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { centraluInputId, type InputReceipt } from '../input-receipts.js'
import { isUuid } from '../../kernel/uuid.js'
import { withAttachmentPaths, type InputObserver } from '../contract.js'
import type { ApprovalDecision, ApprovalScope, Attachment, QuestionAnswer } from '@cc/protocol'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'
import { ClaudeLinks } from './exe-link.js'
import { StartGate } from './start-gate.js'
import type { UsageQuery } from './usage.js'
import type { AgentProcess, CreateSessionOpts, EventSink, InputOrigin, SessionHandle } from '../contract.js'
import { startToolProcess, toolNotInstalled } from '../core/tool-process.js'
import { withStderrTail } from '../../kernel/stream-text.js'
import { ClaudeStreamNormalizer } from './normalize.js'
import { noCodeIntelligenceSettings } from './lsp-plugins.js'
import { adapterNotice, couldNotStop, stopUndelivered, undeliveredError, undeliveredNotice } from '../session-kit.js'
import { MidTurnLedger } from '../core/mid-turn-ledger.js'
import { ClaudeCards } from './session-cards.js'
import { ClaudeServers } from './session-servers.js'
import { permissionOptionsFor, settingSourcesFor } from './permissions.js'
import { liveQueries, probeIds, querySessions } from './live-queries.js'
import type { ClaudeMessage } from './json.js'
import { claudeAutoCompactWindow, claudeCompactAt, claudeQueryOptions, compactPointOff, type ClaudeInput, type QueryHandle } from './sdk-query.js'
import { ClaudeRaceRetry, type RaceMsg } from './refresh-race.js'
import { TURN_START_MS, TurnStartWait } from './turn-start.js'
import { tracksInputs } from './tracked-input.js'
import { initSurfaceLines } from './surface.js'
import { ClaudeScheduleLook } from './schedule-look.js'
import { keepAttachedAppMarks } from '../tool-titles.js'

function isGoalCommand(text: string): boolean {
  return /^\/goal(\s|$)/.test(text.trim())
}

const CLAUDE_TURN = 'claude'

const ofPerson = (input: ClaudeInput): boolean => !input.quiet && !input.parentNote
const mineOf = (input: ClaudeInput): string | null => (input.origin?.kind === 'human' ? input.text : null)

const PROCESS_LOST = 'The session process ended before this agent reported back'

type StreamMsg = { type?: string; session_id?: string; subtype?: string; slash_commands?: unknown; claude_code_version?: unknown; capabilities?: unknown; user_message_uuid?: string; user_message_uuids?: unknown; num_turns?: unknown; parent_tool_use_id?: string | null }

export type ClaudeLaunch = {
  windows: boolean
  executable: () => string | null
  links: ClaudeLinks
  gate: StartGate
  retryDelay: () => number
  closing: Set<Promise<void>>
  exitGraceMs: number
  stopConfirmMs: number
  userSettings: boolean
}

const MID_TURN_READ_GAP_MS = 2_000

export class ClaudeSession implements SessionHandle {
  externalId: string | null = null
  private queue: ClaudeInput[] = []
  private readonly ledger: MidTurnLedger
  private personInputs = new Map<string, ClaudeInput>()
  private turnInput: string | null = null
  private namesInputs = false
  private quietInputs = new Map<string, ClaudeInput>()
  private tracks: boolean | undefined
  sendTracked?: (text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }) => Promise<void> = (text, observer, opts) => {
    const receipt = this.ledger.track(observer, opts?.id)
    this.sendInput(text, receipt.id, receipt, opts?.origin)
    return receipt.done
  }
  private readonly turnStart: TurnStartWait
  private reportedVersion: string | null = null
  private surfaceNoted = false
  private notify: (() => void) | null = null
  private get closed(): boolean {
    return this.ledger.closed
  }
  private spoke = false
  private cliTurnRan = false
  private turnNamed = false
  private query: QueryHandle | null = null
  private readonly stream: ClaudeStreamNormalizer
  private readonly cards: ClaudeCards
  private readonly servers: ClaudeServers
  private goalCommand: boolean | undefined
  private goalKnown: Promise<void> = Promise.resolve()
  private settleGoalKnown: () => void = () => {}
  private sendGate: Promise<void> | null = null
  private readonly gated: ClaudeInput[] = []
  private proc: AgentProcess | null = null
  private readonly raceRetry: ClaudeRaceRetry
  private readonly schedules: ClaudeScheduleLook
  private runKey: string | null = null
  readonly ended: Promise<void>
  get usageQuery(): UsageQuery | null {
    return this.query
  }
  private markEnded: () => void = () => {}

  constructor(
    readonly sessionId: string,
    private opts: CreateSessionOpts,
    private emit: EventSink,
    private launch: ClaudeLaunch,
  ) {
    this.turnStart = new TurnStartWait(() => this.notStarted(), opts.agentVersion)
    this.ended = new Promise<void>((resolve) => (this.markEnded = resolve))
    const sink = emit
    this.emit = (e) => sink(keepAttachedAppMarks(e, () => (opts.apps?.current() ?? []).map((a) => a.server)))
    this.ledger = new MidTurnLedger(sessionId, (e) => this.emit(e), {
      label: 'Claude Code',
      interrupt: (_turn, tracked) => this.askInterrupt(tracked || this.cancelsQueued),
      stopConfirmMs: launch.stopConfirmMs,
      stopRefused: () => this.stream.stopFailed(),
      idleStop: (tracked) => void this.askInterrupt(tracked || this.cancelsQueued).catch((err: Error) => this.emit(couldNotStop(this.sessionId, err))),
      releaseCards: (tracked) => this.releaseForStop(tracked || this.cancelsQueued),
      inFlight: () => this.inFlight(),
      exitWords: PROCESS_LOST,
      connectionEnded: () => this.releaseAgents(PROCESS_LOST),
    })
    this.servers = new ClaudeServers({ sessionId, opts })
    this.cards = new ClaudeCards({ sessionId, opts, emit: (e) => this.emit(e), ownServer: () => this.servers.centraluToolsServer !== null })
    this.stream = new ClaudeStreamNormalizer(sessionId, () => ({
      model: opts.model ?? null,
      effort: opts.effort ?? null,
      verbosity: opts.verbosity ?? null,
      serviceTier: opts.serviceTier ?? null,
    }))
    this.stream.goal.seed(opts.knownGoal)
    this.raceRetry = new ClaudeRaceRetry({
      sessionId,
      emit: (e) => this.emit(e),
      closed: () => this.closed,
      retryDelay: () => this.launch.retryDelay(),
      resend: (sent) => {
        this.queue.push(...sent)
        this.ledger.turnStarted(CLAUDE_TURN)
        this.turnStart.expect()
        this.notify?.()
        this.notify = null
      },
    })
    this.schedules = new ClaudeScheduleLook({ sessionId, emit: (e) => this.emit(e), closed: () => this.closed, tasks: this.stream.tasks })
  }

  async start(): Promise<void> {
    const preset = this.opts.permissionPreset

    const exe = this.launch.executable()
    if (!exe) throw toolNotInstalled(CLAUDE_DESCRIPTOR.label, CLAUDE_DESCRIPTOR.install)
    const run = await this.launch.links.ensure(exe)

    this.servers.load()
    const servers = this.servers.mcpServers()
    const permissionOptions = await permissionOptionsFor(this.opts, this.launch.userSettings)
    const codeIntelligence = this.opts.noCodeIntelligence
      ? { settings: await noCodeIntelligenceSettings(this.opts.cwd, settingSourcesFor(this.opts, this.launch.userSettings) as { settingSources?: SettingSource[] }) }
      : {}

    await this.launch.gate.turn()
    this.runKey = run.key
    this.launch.links.acquire(this.runKey)

    const q: QueryHandle = (this.query = query({
      prompt: this.input(),
      options: claudeQueryOptions({
        sessionId: this.sessionId,
        opts: this.opts,
        userSettings: this.launch.userSettings,
        executablePath: run.path,
        servers,
        permissionOptions,
        codeIntelligence,
        spawn: (o) => (this.proc = startToolProcess(o, { sessionId: this.sessionId, ...(this.opts.spawn ? { spawn: this.opts.spawn } : {}) })),
        canUseTool: (toolName, toolInput, options) => this.cards.canUseTool(preset, toolName, toolInput, options),
      }),
    }))
    if (!probeIds.has(this.sessionId)) liveQueries.add(q)
    querySessions.set(q, this.sessionId)

    this.goalKnown = new Promise<void>((resolve) => (this.settleGoalKnown = resolve))
    q.supportedCommands()
      .then((list) => {
        if (this.goalCommand === undefined && Array.isArray(list)) this.goalCommand = list.some((c) => c?.name === 'goal')
      })
      .catch(() => {})
      .finally(() => this.settleGoalKnown())

    void this.read(q)
  }

  private async *input() {
    while (!this.closed) {
      const next = this.queue.shift()
      if (next !== undefined) {
        if (!next.quiet) this.raceRetry.read(next)
        const sentAs = next.sentAs ?? next.uuid
        this.turnStart.wrote(sentAs)
        if (ofPerson(next)) this.personInputs.set(next.uuid, next)
        yield {
          type: 'user' as const,
          parent_tool_use_id: null,
          session_id: this.externalId ?? '',
          uuid: sentAs,
          message: { role: 'user' as const, content: [{ type: 'text' as const, text: next.text }] },
          ...(next.origin ? { origin: next.origin } : {}),
          ...(next.quiet ? { shouldQuery: false } : {}),
        }
        continue
      }
      await new Promise<void>((r) => (this.notify = r))
    }
  }

  private async read(q: QueryHandle): Promise<void> {
    try {
      for await (const msg of q) {
        if (this.closed) break
        this.spoke = true
        this.onMessage(q, msg)
      }
      liveQueries.delete(q)
      this.settleGoalKnown()
      if (!this.closed) this.ledger.exited(false, 'claude process ended unexpectedly')
    } catch (err) {
      liveQueries.delete(q)
      this.settleGoalKnown()
      if (this.closed) return
      this.ledger.exited(false, withStderrTail((err as Error).message, this.proc))
    } finally {
      this.launch.links.release(this.runKey)
      this.runKey = null
      this.markEnded()
    }
  }

  private inFlight(): boolean {
    return !this.spoke || this.ledger.tracking > 0 || this.cards.pending.size > 0 || this.cards.questions.size > 0 || this.queue.length > 0 ||
      this.quietInputs.size > 0 || this.stream.backgroundRunning || this.raceRetry.held.length > 0 || this.sendGate !== null
  }

  private onMessage(q: QueryHandle, said: ClaudeMessage): void {
    const msg = this.raceRetry.ownIds(said)
    const m = msg as StreamMsg
    this.turnStart.saw(m)
    if ((!this.ledger.turnRunning || !this.turnNamed) && !m.parent_tool_use_id && (m.type === 'assistant' || m.type === 'stream_event')) {
      const opening = !this.ledger.turnRunning
      if (opening) {
        this.ledger.turnStarted(CLAUDE_TURN)
        this.cliTurnRan = true
        this.turnInput = this.tracks || this.namesInputs ? null : ([...this.personInputs.keys()].at(-1) ?? null)
      }
      this.turnNamed = true
      if (!this.cards.pending.size && !this.cards.questions.size) {
        this.startInputs = m.user_message_uuid ? [m.user_message_uuid] : this.tracks ? [] : null
        if (opening || this.startInputs !== null) this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
        this.startInputs = null
      }
    }
    if (m.user_message_uuid) {
      this.ledger.accept(m.user_message_uuid)
      this.turnInput = m.user_message_uuid
    }
    if (m.type === 'system' && m.subtype === 'init') this.onInit(m)
    this.servers.noteAppCalls(msg)
    if (m.type === 'assistant') this.raceRetry.seen(msg as RaceMsg)
    let events = this.stream.push(msg)
    let quietOnly = false
    if (m.type === 'result') {
      const named = Array.isArray(m.user_message_uuids) ? m.user_message_uuids.filter((x): x is string => typeof x === 'string') : []
      const ids = named.length > 0 ? named : m.user_message_uuid ? [m.user_message_uuid] : m.num_turns === 0 ? [...this.quietInputs.keys()].slice(0, 1) : []
      quietOnly = ids.length > 0 && ids.every((id) => this.quietInputs.has(id)) && !this.cliTurnRan
      this.cliTurnRan = false
      this.turnNamed = false
      for (const id of ids) this.quietInputs.delete(id)
      if (quietOnly) events = events.filter((e) => e.type !== 'turn_complete' && e.type !== 'usage_update')
    }
    const retrying = m.type === 'result' && this.raceRetry.afterResult(msg as RaceMsg)
    const took = !retrying && this.tracks ? (Array.isArray(m.user_message_uuids) ? m.user_message_uuids.filter((id): id is string => typeof id === 'string') : []) : null
    if (m.type === 'result' && !retrying) {
      const result = msg as { user_message_uuid?: string; user_message_uuids?: string[] }
      const named = result.user_message_uuids ?? (result.user_message_uuid ? [result.user_message_uuid] : [])
      const first = [...this.personInputs.keys()].findIndex((id) => named.includes(id))
      if (first > 0) for (const id of [...this.personInputs.keys()].slice(0, first)) this.personInputs.delete(id)
      for (const id of named) this.personInputs.delete(id)
      this.namesInputs ||= named.length > 0
      if (!this.namesInputs && !this.tracks) for (const id of this.answeredInputs()) this.personInputs.delete(id)
    }
    let completedInputs: string[] | undefined
    if (m.type === 'result' && !retrying && this.ledger.tracking && events.some((e) => e.type === 'turn_complete' || e.type === 'error')) {
      const result = msg as { user_message_uuid?: string; user_message_uuids?: string[] }
      const ids = result.user_message_uuids ?? []
      const failure = events.find((e) => e.type === 'error')
      if (ids.length && failure?.type === 'error') this.cancelParentNotes(new Error(failure.error.message))
      else if (ids.length) completedInputs = ids
    }
    if (retrying) events = events.filter((e) => e.type !== 'error')
    if (m.type === 'result' && !quietOnly) this.ledger.endSaid(events, completedInputs, took)
    else this.ledger.said(events)
    this.schedules.arm()
    if (m.type === 'result' && !retrying) {
      this.stopMidTurnRead()
      void this.reportContext(q)
    }
    else if (m.type === 'assistant' && (m as { parent_tool_use_id?: unknown }).parent_tool_use_id == null) this.readContextMidTurn(q)
  }

  private readContextMidTurn(q: QueryHandle): void {
    if (this.midTurnTimer) return
    const wait = this.midTurnReadAt + MID_TURN_READ_GAP_MS - Date.now()
    if (wait > 0) {
      this.midTurnTimer = setTimeout(() => {
        this.midTurnTimer = null
        this.readContextMidTurn(q)
      }, wait)
      this.midTurnTimer.unref?.()
      return
    }
    this.midTurnReadAt = Date.now()
    if (!this.closed) void this.reportContext(q)
  }
  private stopMidTurnRead(): void {
    if (this.midTurnTimer) clearTimeout(this.midTurnTimer)
    this.midTurnTimer = null
  }
  private midTurnTimer: ReturnType<typeof setTimeout> | null = null
  private midTurnReadAt = 0

  private onInit(m: StreamMsg): void {
    if (m.session_id) this.externalId = m.session_id
    if (this.tracks === undefined) {
      this.tracks = tracksInputs(m)
      if (!this.tracks) {
        this.sendTracked = undefined
        this.ledger.completeTracked()
      }
    }
    if (typeof m.claude_code_version === 'string' && m.claude_code_version !== this.reportedVersion) {
      this.reportedVersion = m.claude_code_version
      this.emit({ type: 'agent_version', sessionId: this.sessionId, version: m.claude_code_version })
    }
    if (Array.isArray(m.slash_commands)) {
      this.goalCommand = m.slash_commands.includes('goal')
      this.settleGoalKnown()
      if (!this.surfaceNoted) {
        this.surfaceNoted = true
        for (const line of initSurfaceLines(this.sessionId, m.slash_commands)) console.error(line)
      }
    }
  }

  send(text: string, opts?: { origin?: InputOrigin; id?: string; quiet?: boolean; attachments?: readonly Attachment[] }): void {
    this.sendInput(withAttachmentPaths(text, opts?.attachments), opts?.id !== undefined && isUuid(opts.id) ? opts.id : centraluInputId(), undefined, opts?.origin, opts?.quiet)
  }

  queuedInputs(): number {
    return this.untrackedInputs() + this.gated.filter(ofPerson).length + this.ledger.untaken
  }

  private answeredInputs(): string[] {
    const ids = [...this.personInputs.keys()]
    return ids.slice(0, ids.indexOf(this.turnInput ?? '') + 1)
  }

  private untrackedInputs(): number {
    return this.queue.filter(ofPerson).length + this.personInputs.size
  }

  nudge(text: string): boolean {
    if (this.closed) return false
    this.send(text, { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    return true
  }

  private startInputs: readonly string[] | null = null
  turnStartInputs(): readonly string[] | null {
    return this.startInputs
  }

  turnInputs(): readonly string[] | null {
    return this.ledger.endingInputs
  }

  private sendInput(text: string, uuid = centraluInputId(), note?: InputReceipt, origin?: InputOrigin, quiet?: boolean): void {
    const goal = isGoalCommand(text)
    if (!this.sendGate && !(goal && this.goalCommand === undefined)) {
      this.deliver(text, uuid, !!note, origin, quiet)
      return
    }
    this.gated.push({ text, uuid, parentNote: !!note, ...(origin ? { origin } : {}), ...(quiet ? { quiet } : {}) })
    const gate = (this.sendGate = (this.sendGate ?? this.goalKnown).then(() => {
      if (this.gated.shift() && !note?.cancelled) this.deliver(text, uuid, !!note, origin, quiet)
    }))
    void gate.then(() => {
      if (this.sendGate === gate) this.sendGate = null
    })
  }

  private deliver(text: string, uuid: ReturnType<typeof randomUUID>, parentNote: boolean, origin?: InputOrigin, quiet?: boolean): void {
    if (quiet) {
      const input: ClaudeInput = { text, uuid, parentNote, ...(origin ? { origin } : {}), quiet: true }
      this.quietInputs.set(uuid, input)
      this.queue.push(input)
      this.notify?.()
      this.notify = null
      return
    }
    if (isGoalCommand(text)) {
      if (this.goalCommand !== true) {
        this.emit(adapterNotice(
          this.sessionId,
          "This Claude Code does not offer /goal to Centralu (it is not in the CLI's command list) — update Claude Code to use goals here. Sent as a message, the model would only pretend to keep one.",
        ))
        if (!this.ledger.turnRunning) this.emit({ type: 'turn_complete', sessionId: this.sessionId })
        return
      }
      this.stream.goal.commandSent()
    }
    const starting = !this.ledger.turnRunning
    if (starting) {
      this.turnNamed = false
      this.turnInput = uuid
    }
    this.queue.push({ text, uuid, parentNote, ...(origin ? { origin } : {}) })
    this.ledger.turnStarted(CLAUDE_TURN)
    if (starting) this.turnStart.expect()
    this.notify?.()
    this.notify = null
    if (starting) this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }

  respondApproval(requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): boolean {
    return this.cards.respondApproval(requestId, decision, scope, matcher)
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    return this.cards.answerQuestion(requestId, answers)
  }

  applyRules(matchers: readonly string[]): void {
    this.cards.applyRules(matchers)
  }

  async listCommands(): Promise<{ name: string; description?: string; argumentHint?: string }[]> {
    if (!this.query) throw new Error('Session is not ready yet')
    return this.query.supportedCommands()
  }

  private async reportContext(q: QueryHandle): Promise<void> {
    const asked = ++this.contextAsked
    try {
      const usage = await q.getContextUsage()
      if (asked < this.contextApplied) return
      this.contextApplied = asked
      const used = Number(usage?.totalTokens ?? 0)
      const window = Number(usage?.maxTokens ?? 0)
      this.contextWindow = window > 0 ? window : null
      if (window > 0 && used >= 0 && used <= window) {
        const model = typeof usage?.model === 'string' && usage.model ? usage.model : undefined
        const threshold = Number(usage?.autoCompactThreshold ?? 0)
        const compactAt = claudeCompactAt(this.opts, threshold)
        this.emit({ type: 'context_update', sessionId: this.sessionId, used, window, exactness: 'exact', ...(model ? { model } : {}), ...(compactAt !== undefined ? { compactAt } : {}) })
        this.checkCompactPoint(threshold)
      }
    } catch {}
  }

  private checkCompactPoint(reported: number): void {
    if (this.compactPointSaid) return
    const passed = this.opts.autoCompactTokens ? claudeAutoCompactWindow(this.opts.autoCompactTokens) : undefined
    const expected = compactPointOff(passed, reported, this.contextWindow)
    if (expected === null) return
    this.compactPointSaid = true
    console.error(`[claude] ${this.sessionId.slice(0, 8)} compacts at ${reported} tokens, not the ${expected} Centralu asked for`)
  }
  private compactPointSaid = false
  private contextAsked = 0
  private contextApplied = 0
  private contextWindow: number | null = null

  interrupt(): void {
    this.ledger.stopByPerson()
  }

  private get cancelsQueued(): boolean {
    return this.tracks === true
  }

  private releaseForStop(cancelQueued: boolean): void {
    this.turnStart.stop()
    const held = [...(cancelQueued ? this.queue.filter((input) => !input.parentNote && !input.quiet) : []), ...this.raceRetry.held.filter((input) => !input.parentNote)]
    if (cancelQueued) this.queue = this.queue.filter((input) => input.quiet)
    this.reportUndelivered(held.length, held.flatMap((input) => mineOf(input) ?? []))
    this.opts.apps?.cancelAll()
    this.raceRetry.cancel()
    this.cards.releaseApprovals('Stopped by user')
    this.cards.releaseQuestions('Stopped by user')
    if (this.ledger.turnRunning) this.stream.stopped()
  }

  private async askInterrupt(cancelQueued: boolean): Promise<void> {
    const response = await this.query?.interrupt(cancelQueued ? { cancelQueued: true } : undefined)
    const cancelled = (response as { cancelled?: unknown } | undefined)?.cancelled
    if (Array.isArray(cancelled)) {
      const ids = cancelled.filter((id): id is string => typeof id === 'string').map((id) => this.raceRetry.ownId(id))
      let count = 0
      const mine: string[] = []
      for (const id of ids) {
        const input = this.personInputs.get(id)
        if (!input) continue
        this.personInputs.delete(id)
        count++
        const text = mineOf(input)
        if (text !== null) mine.push(text)
      }
      this.reportUndelivered(count, mine)
      for (const id of ids) {
        const quiet = this.quietInputs.get(id)
        if (!quiet) continue
        this.quietInputs.delete(id)
        this.deliver(quiet.text, centraluInputId(), false, quiet.origin, true)
      }
    }
  }

  private cancelParentNotes(reason: Error): void {
    const ids = this.ledger.failTracked(reason)
    this.queue = this.queue.filter((input) => !input.parentNote)
    this.raceRetry.dropNotes()
    const query = this.query
    if (!query?.cancelAsyncMessage || this.personInputs.size || this.queue.length || this.raceRetry.held.length || this.sendGate) return
    for (const id of ids) void query.cancelAsyncMessage(id).catch((error: Error) => {
      this.emit({ type: 'error', sessionId: this.sessionId, error: {
        code: 'internal', message: `Could not cancel the parent note: ${error.message}`, retryable: false,
      } })
    })
  }

  private notStarted(): void {
    const untracked = this.untrackedInputs()
    if (this.closed || untracked + this.ledger.untaken === 0) return
    const within = `in ${TURN_START_MS / 1000} s`
    this.queue = this.queue.filter((input) => input.quiet)
    this.personInputs.clear()
    this.ledger.failTracked(new Error(`Claude Code started no turn for it ${within}`))
    const ended = untracked > 0 ? undeliveredError(this.sessionId, untracked, `got no turn from Claude Code ${within}`) : { type: 'error' as const, sessionId: this.sessionId, error: { code: 'internal' as const, message: `Claude Code started no turn for its input ${within}, so it did not run`, retryable: true } }
    this.ledger.endSaid([ended], undefined, null)
  }

  private reportUndelivered(count: number, mine: readonly string[]): void {
    const said = stopUndelivered(this.sessionId, count, mine)
    if (said) this.emit(said)
  }

  async stopBackgroundTask(taskId: string): Promise<void> {
    if (!this.query || this.closed) throw new Error('The session process is not running')
    await this.query.stopTask(taskId)
  }

  async dispose(): Promise<void> {
    this.turnStart.stop()
    this.ledger.failTracked(new Error('The session closed before the parent note finished'))
    this.ledger.close()
    this.stopMidTurnRead()
    this.notify?.()
    this.settleGoalKnown()
    this.opts.apps?.close()
    for (const id of this.answeredInputs()) this.personInputs.delete(id)
    const inputs = [...this.personInputs.values(), ...this.queue.splice(0), ...this.raceRetry.held, ...this.gated.splice(0)]
    const held = [...new Map(inputs.map((input) => [input.uuid, input])).values()]
    this.raceRetry.cancel()
    const said = undeliveredNotice(this.sessionId, held.length, 'were still queued when the session closed', held.flatMap((input) => mineOf(input) ?? []))
    if (said) this.emit(said)
    this.cards.releaseApprovals('Session closed')
    this.cards.releaseQuestions('Session closed')
    this.releaseAgents('The session closed before this agent reported back')
    if (this.query) {
      liveQueries.delete(this.query)
      this.query.close()
      const ended = this.ended
      if (!this.launch.closing.has(ended)) {
        this.launch.closing.add(ended)
        void ended.then(() => this.launch.closing.delete(ended))
      }
    }
  }

  private releaseAgents(why: string): void {
    this.schedules.stop()
    for (const e of this.stream.release(why)) this.emit(e)
  }

}
