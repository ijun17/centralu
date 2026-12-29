import type { Attachment, NormalizedEvent } from '@cc/protocol'
import { withStderrTail } from '../../kernel/stream-text.js'
import { INTERRUPTED_BY_TOOL, type AgentProcess, type AgentSpawnSpec, type EventSink, type InputObserver, type InputOrigin, type InputReports } from '../contract.js'
import { InputReceipts } from '../input-receipts.js'
import { noTurnFrom, QUEUED_AT_CLOSE, QUEUED_AT_STOP, stopNotEnded } from '../session-kit.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from './seam.js'
import { startToolProcess, stopToolProcess, type ToolStart } from './tool-process.js'

export const STOP_CONFIRM_MS = 10_000

type Phase = 'opening' | 'ready' | 'closed'

type Queued = { input: TurnInput; named: string | null; read?: true }

type Turn = {
  inputs: Queued[]
  stopAsked: boolean
  stopTimer?: ReturnType<typeof setTimeout>
}

const ended = (proc: AgentProcess): boolean => proc.exitCode !== null || proc.signalCode != null

const namesOf = (inputs: readonly Queued[]): string[] => inputs.flatMap((q) => q.named ?? [])

export type CoreSessionOpts = {
  sessionId: string
  resumeExternalId: string | null
  spec: AgentSpawnSpec
  start: Omit<ToolStart, 'sessionId'>
  inputs?: InputReports
  stopConfirmMs?: number
}

export class CoreSession<W extends ToolWire = ToolWire> {
  readonly ready: Promise<void>
  externalId: string | null
  private phase: Phase = 'opening'
  private turn: Turn | null = null
  private readonly queue: Queued[] = []
  private readonly receipts = new InputReceipts()
  private process: AgentProcess | null = null
  private lastTurnInputs: string[] = []
  private readonly stopConfirmMs: number

  constructor(
    private readonly core: CoreSessionOpts,
    protected readonly emit: EventSink,
    protected readonly wire: W,
  ) {
    this.stopConfirmMs = core.stopConfirmMs ?? STOP_CONFIRM_MS
    this.externalId = core.resumeExternalId
    this.ready = this.open()
    this.ready.catch(() => {})
  }

  get sessionId(): string {
    return this.core.sessionId
  }

  commandsLeft(): boolean {
    return this.process !== null && !ended(this.process) && this.process.commandsLeft?.() === true
  }

  private async open(): Promise<void> {
    const proc = startToolProcess(this.core.spec, { ...this.core.start, sessionId: this.sessionId })
    this.process = proc
    proc.once('exit', (code: number | null) => this.exited(proc, code))
    proc.on('error', () => this.exited(proc, null))
    const { externalId } = await this.wire.open(this.ioFor(proc), this.externalId === null ? null : { externalId: this.externalId })
    if (this.closed) throw new Error(`${this.wire.label} ended while it was opening`)
    this.externalId = externalId ?? this.externalId
    this.phase = 'ready'
    this.drain()
  }

  private ioFor(proc: AgentProcess): CoreIo {
    return {
      process: proc,
      emit: (e) => this.emit(e),
      inputAccepted: (id) => this.accepted(id),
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
    if (this.turn && byPerson && this.wire.questionOpen?.()) {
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
    if (this.phase !== 'ready') return
    const waiting = this.queue.find((q) => !this.turn || !this.held(q))
    if (this.turn) return void (waiting && this.wire.join?.(waiting.input))
    const { agentRuns } = this.wire
    if (!agentRuns && (!waiting || this.held(waiting))) return
    const next = this.unqueue(agentRuns ?? waiting?.input.id)
    const handle = this.handleOf(this.begin(next ? [next] : []))
    try {
      this.wire.startTurn(next?.input ?? null, handle)
    } catch (err) {
      const failure = err instanceof Error ? err : new Error(String(err))
      handle.end({ how: 'failed', error: { code: 'internal', message: `${this.wire.label}: ${failure.message}`, retryable: true }, inputError: failure })
    }
    this.drain()
  }

  private begin(inputs: Queued[]): Turn {
    const turn: Turn = { inputs, stopAsked: false }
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

  private get closed(): boolean {
    return this.phase === 'closed'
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

  private exited(proc: AgentProcess, code: number | null): void {
    if (this.phase === 'closed') return
    this.wire.connectionEnded?.()
    const turn = this.turn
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
      if (this.process) await stopToolProcess(this.process, { exited: ended(this.process) })
    } finally {
      this.receipts.failAll(new Error('the session closed'), true)
    }
  }
}
