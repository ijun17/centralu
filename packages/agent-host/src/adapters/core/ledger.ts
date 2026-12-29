import type { Attachment, NormalizedEvent } from '@cc/protocol'
import { withStderrTail } from '../../kernel/stream-text.js'
import { INTERRUPTED_BY_TOOL, type AgentProcess, type EventSink, type InputObserver, type InputOrigin, type InputReports } from '../contract.js'
import { InputReceipts } from '../input-receipts.js'
import { noTurnFrom, QUEUED_AT_CLOSE, QUEUED_AT_STOP, stopNotEnded } from '../session-kit.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from './seam.js'
import { isMissingProgram, SessionProcess, toolNotInstalled, type ToolStart } from './tool-process.js'

export const STOP_CONFIRM_MS = 10_000

type Phase = 'opening' | 'ready' | 'closed'

type Queued = { input: TurnInput; named: string | null; read?: true }

type Turn = {
  inputs: Queued[]
  stopAsked: boolean
  proc: AgentProcess
  stopTimer?: ReturnType<typeof setTimeout>
}

const namesOf = (inputs: readonly Queued[]): string[] => inputs.flatMap((q) => q.named ?? [])

export type CoreSessionOpts = {
  sessionId: string
  resumeExternalId: string | null
  start: Omit<ToolStart, 'sessionId'>
  inputs?: InputReports
  stopConfirmMs?: number
}

export class CoreSession<W extends ToolWire = ToolWire> {
  readonly ready: Promise<void>
  private phase: Phase = 'opening'
  private turn: Turn | null = null
  private readonly queue: Queued[] = []
  private readonly receipts = new InputReceipts()
  private readonly process: SessionProcess
  private live: AgentProcess | null = null
  private readonly expectedExits = new WeakSet<AgentProcess>()
  private launching = false
  private lastTurnInputs: string[] = []
  private readonly stopConfirmMs: number

  constructor(
    private readonly core: CoreSessionOpts,
    protected readonly emit: EventSink,
    protected readonly wire: W,
  ) {
    this.stopConfirmMs = core.stopConfirmMs ?? STOP_CONFIRM_MS
    this.process = new SessionProcess(wire.label, wire.launch, { ...core.start, sessionId: core.sessionId, onStart: (proc) => this.watch(proc), ...(wire.install === undefined ? {} : { install: wire.install }) }, core.resumeExternalId)
    this.ready = this.open()
    this.ready.catch(() => {})
  }

  get sessionId(): string {
    return this.core.sessionId
  }

  get externalId(): string | null {
    return this.process.externalId
  }

  commandsLeft(): boolean {
    return this.process.current?.commandsLeft?.() === true
  }

  private async open(): Promise<void> {
    await this.openOn(await this.process.start())
    if (this.phase === 'opening') this.phase = 'ready'
    this.drain()
  }

  private async openOn(proc: AgentProcess): Promise<void> {
    const io = this.ioFor(proc)
    const id = this.process.externalId
    const opened = await this.wire.open(io, id === null ? null : { externalId: id })
    if (opened.externalId !== null) io.externalId(opened.externalId)
  }

  private ioFor(proc: AgentProcess): CoreIo {
    return {
      process: proc,
      emit: (e) => this.emit(e),
      inputAccepted: (id) => this.accepted(id),
      externalId: (id) => this.process.noteExternalId(id, proc),
      inputReturned: (id) => this.returned(id),
      next: () => this.drain(),
    }
  }

  private accepted(id: string): void {
    this.receipts.accept(id)
    const joined = this.unqueue(id)
    if (joined) this.turn?.inputs.push(joined)
    const input = joined ?? this.turn?.inputs.find((q) => q.input.id === id)
    if (!input) return
    input.read = true
    this.core.inputs?.took(namesOf([input]))
  }

  private returned(id: string): void {
    if (this.phase === 'closed') return
    this.dropQueue(this.turn?.stopAsked ? QUEUED_AT_STOP : noTurnFrom(this.wire.label), false, this.queue.filter((q) => q.input.id === id))
    this.drain()
  }

  private unqueue(id: string | undefined): Queued | undefined {
    const at = this.queue.findIndex((q) => q.input.id === id)
    return at < 0 ? undefined : this.queue.splice(at, 1)[0]
  }

  private held(q: Queued): boolean {
    return this.wire.holds?.(q.input.id) === true
  }

  stopping(): boolean {
    return this.turn?.stopAsked === true
  }

  private watch(proc: AgentProcess): void {
    this.live = proc
    let seen = false
    const gone = (code: number | null, err?: Error) => {
      if (seen) return
      seen = true
      this.exited(proc, code, err)
    }
    proc.once('exit', (code: number | null) => gone(code))
    proc.on('error', (err: Error) => gone(null, err))
  }

  send(text: string, opts?: { origin?: InputOrigin; byPerson?: true; id?: string; compact?: boolean; attachments?: readonly Attachment[] }): void {
    void this.enqueue(text, opts?.id ?? null, opts?.compact === true, undefined, opts?.byPerson === true || opts?.origin?.kind === 'human', opts?.attachments)
  }

  sendTracked(text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }): Promise<void> {
    return this.enqueue(text, opts?.id ?? null, false, observer)
  }

  private enqueue(text: string, named: string | null, compact: boolean, observer?: InputObserver, byPerson = false, attachments?: readonly Attachment[]): Promise<void> {
    const receipt = this.receipts.create(observer)
    if (this.phase === 'closed') {
      this.receipts.fail([receipt.id], new Error(`${this.wire.label} session is closed`))
      return receipt.done
    }
    this.queue.push({ input: { id: receipt.id, text, compact, ...(attachments?.length ? { attachments } : {}) }, named })
    if (this.turn && byPerson && (this.wire.turns.interruptForInput || this.wire.questionOpen?.())) {
      this.interruptForInput()
    } else {
      this.drain()
    }
    return receipt.done
  }

  turnInputs(): readonly string[] {
    return this.lastTurnInputs
  }

  queuedInputs(): number {
    return this.queue.length
  }

  private drain(): void {
    if (this.phase !== 'ready' || this.launching) return
    const waiting = this.queue.find((q) => !this.turn || !this.held(q))
    if (this.turn) return void (waiting && this.wire.join?.(waiting.input))
    const { agentRuns } = this.wire
    if (!agentRuns && (!waiting || this.held(waiting))) return
    if (this.needsProcess()) {
      void this.replaceProcess()
      return
    }
    const proc = this.live
    if (!proc) return
    const next = this.unqueue(agentRuns ?? waiting?.input.id)
    const handle = this.handleOf(this.begin(next ? [next] : [], proc))
    try {
      this.wire.startTurn(next?.input ?? null, handle)
    } catch (err) {
      const failure = err instanceof Error ? err : new Error(String(err))
      handle.end({ how: 'failed', error: { code: 'internal', message: `${this.wire.label}: ${failure.message}`, retryable: true }, inputError: failure })
    }
    this.drain()
  }

  private begin(inputs: Queued[], proc: AgentProcess): Turn {
    const turn: Turn = { inputs, stopAsked: false, proc }
    this.turn = turn
    this.startInputs = namesOf(inputs)
    try {
      this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    } finally {
      this.startInputs = null
    }
    return turn
  }

  private startInputs: readonly string[] | null = null
  turnStartInputs(): readonly string[] | null {
    return this.startInputs
  }

  private handleOf(turn: Turn): RunningTurn {
    return {
      get stopAsked() {
        return turn.stopAsked
      },
      end: (ending, events) => this.endTurn(turn, ending, events),
    }
  }

  private needsProcess(): boolean {
    if (!this.wire.turns.interruptEndsProcess) return false
    return this.live === null || this.expectedExits.has(this.live)
  }

  private get closed(): boolean {
    return this.phase === 'closed'
  }

  private async replaceProcess(): Promise<void> {
    this.launching = true
    this.phase = 'opening'
    try {
      const proc = this.process.current ? await this.process.relaunch() : await this.process.start()
      await this.openOn(proc)
    } catch (err) {
      this.launching = false
      if (this.closed) return
      const failure = err instanceof Error ? err : new Error(String(err))
      if (Reflect.get(failure, 'code') === 'tool_not_installed') return this.goneMissing()
      const proc = this.live
      this.phase = 'closed'
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'adapter_crashed', message: withStderrTail(`${this.wire.label} could not start again: ${failure.message}`, proc), retryable: true } })
      await this.process.close()
      return
    }
    this.launching = false
    if (this.phase === 'opening') this.phase = 'ready'
    this.drain()
  }

  private async goneMissing(): Promise<void> {
    if (this.closed) return
    this.phase = 'closed'
    this.launching = false
    const answer = toolNotInstalled(this.wire.label, this.wire.install)
    this.dropQueue('were still queued when the agent could not start again', true)
    this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'tool_not_installed', message: answer.message, retryable: false } })
    await this.process.close()
  }

  interrupt(): void {
    const turn = this.turn
    if (!turn || this.phase !== 'ready') return
    turn.stopAsked = true
    this.dropQueue(QUEUED_AT_STOP)
    this.wire.takeBack?.()
    this.wire.interrupt?.()
    this.wire.releaseCards()
    if (!turn.stopTimer) {
      turn.stopTimer = setTimeout(() => {
        if (this.turn === turn) this.emit(stopNotEnded(this.sessionId, this.wire.label))
      }, this.stopConfirmMs)
      turn.stopTimer.unref?.()
    }
    if (this.wire.turns.interruptEndsProcess) {
      this.expectedExits.add(turn.proc)
      this.process.interrupt()
    }
  }

  protected interruptForInput(): void {
    const turn = this.turn
    if (!turn || this.phase !== 'ready' || turn.stopAsked) return
    turn.stopAsked = true
    if (turn.inputs.length > 0 && !turn.inputs.some((q) => q.read)) return
    this.wire.interrupt?.()
    this.wire.releaseCards()
    if (!turn.stopTimer) {
      turn.stopTimer = setTimeout(() => {
        if (this.turn === turn) this.emit(stopNotEnded(this.sessionId, this.wire.label))
      }, this.stopConfirmMs)
      turn.stopTimer.unref?.()
    }
    if (this.wire.turns.interruptEndsProcess) {
      this.expectedExits.add(turn.proc)
      this.process.interrupt()
    }
  }

  private endTurn(turn: Turn, ending: TurnEnding, events?: () => readonly NormalizedEvent[]): void {
    if (this.turn !== turn || this.phase === 'closed') return
    if (turn.stopTimer) clearTimeout(turn.stopTimer)
    this.wire.turnOver()
    this.wire.releaseCards()
    const inputs = namesOf(turn.inputs)
    this.lastTurnInputs = inputs
    this.turn = null
    for (const e of events?.() ?? []) this.emit(e)
    const ids = turn.inputs.map((q) => q.input.id)
    const sessionId = this.sessionId
    switch (ending.how) {
      case 'complete':
        this.emit({ type: 'turn_complete', sessionId })
        this.receipts.complete(ids)
        break
      case 'interrupted':
        this.emit({ type: 'state_change', sessionId, state: 'waiting_input', reason: turn.stopAsked ? 'interrupted' : INTERRUPTED_BY_TOOL })
        if (turn.stopAsked) this.receipts.fail(ids, new Error('The parent note was stopped before it finished'))
        else this.receipts.complete(ids)
        break
      case 'failed':
        this.emit({ type: 'error', sessionId, error: ending.error })
        if (ending.inputError) this.receipts.fail(ids, ending.inputError)
        else this.receipts.complete(ids)
        void ending.resetLater?.then((resumeAt) => {
          if (resumeAt && this.lastTurnInputs === inputs && !this.turn && !this.closed) this.emit({ type: 'limit_reached', sessionId, resumeAt })
        }).catch((err: unknown) => console.error(`[${this.wire.label}] the reset of the limit could not be read:`, err))
    }
    this.drain()
  }

  private exited(proc: AgentProcess, code: number | null, err?: Error): void {
    if (this.phase === 'closed' || proc !== this.live) return
    this.live = null
    if (this.launching && isMissingProgram(err)) {
      void this.goneMissing()
      return
    }
    this.wire.connectionEnded?.()
    const turn = this.turn
    if (this.expectedExits.has(proc)) {
      if (turn?.proc === proc) this.endTurn(turn, { how: 'interrupted' })
      else this.drain()
      return
    }
    const wasOpen = this.phase === 'ready'
    this.phase = 'closed'
    this.wire.releaseCards()
    this.turn = null
    if (turn?.stopTimer) clearTimeout(turn.stopTimer)
    const failure = new Error(`${this.wire.label} exited${code === null ? '' : ` (code ${code})`}`)
    if (turn) {
      this.wire.turnOver()
      this.receipts.fail(turn.inputs.map((q) => q.input.id), failure)
    }
    if (turn || !wasOpen) {
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'adapter_crashed', message: withStderrTail(failure.message, proc), retryable: true } })
    } else {
      this.emit({ type: 'session_live', sessionId: this.sessionId, live: false, reason: 'asleep' })
    }
  }

  private dropQueue(when: string, closed = false, dropped = this.queue.filter((q) => !this.held(q))): void {
    for (const q of dropped) this.unqueue(q.input.id)
    this.receipts.fail(dropped.map((q) => q.input.id), new Error(`${dropped.length} message(s) ${when}`))
    this.core.inputs?.dropped(namesOf([...(this.turn?.inputs ?? []).filter((q) => !q.read), ...dropped]), when, closed)
  }

  async dispose(): Promise<void> {
    const open = this.phase !== 'closed'
    this.phase = 'closed'
    if (open) this.wire.releaseCards()
    this.dropQueue(QUEUED_AT_CLOSE, true)
    const turn = this.turn
    this.turn = null
    if (turn) {
      this.wire.turnOver('Centralu stopped this session while the call ran')
      if (turn.stopTimer) clearTimeout(turn.stopTimer)
    }
    try {
      if (open) await this.wire.close({ turnRunning: turn !== null }).catch(() => {})
      this.wire.connectionEnded?.()
      await this.process.close()
    } finally {
      this.receipts.failAll(new Error('the session closed'), true)
    }
  }
}
